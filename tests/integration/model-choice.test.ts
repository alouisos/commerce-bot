import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

const current = vi.hoisted(() => ({ user: { id: "", email: "", emailVerified: true } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The fake model, with every request kept; `fail` makes the next reply spend its output limit on nothing.
const model = vi.hoisted(() => ({ requests: [] as { model?: string }[], fail: false }));
vi.mock("@/lib/chat/model", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/chat/model")>();
  return {
    ...mod,
    streamModelReply: (req: Parameters<typeof mod.streamModelReply>[0]) => {
      model.requests.push(req);
      if (model.fail) {
        const done = Promise.reject(
          new mod.ModelEmptyReplyError("claude-haiku-5-5", { inputTokens: 8000, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 }),
        );
        done.catch(() => {});
        return { textStream: (async function* () {})(), done };
      }
      return mod.streamModelReply(req);
    },
  };
});

import { db } from "@/db/client";
import { promptCache, sites, usageEvents } from "@/db/schema";
import { testChat } from "@/lib/chat/test-chat";
import { replaceChunks } from "@/lib/kb/store";
import { offerPrompt } from "@/lib/prompts/offer";
import { getSiteByPublicKey } from "@/lib/sites";
import { saveSettingsAction } from "@/app/app/sites/[siteId]/settings/actions";
import { testChatAction } from "@/app/app/sites/[siteId]/ask/test/actions";
import TestAssistantPage from "@/app/app/sites/[siteId]/ask/test/page";
import SettingsPage from "@/app/app/sites/[siteId]/settings/page";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeSource, makeUser } from "../helpers/factories";

beforeEach(async () => {
  await resetDb();
  model.requests.length = 0;
  model.fail = false;
});

const SONNET = "claude-sonnet-5-5";
const HAIKU = "claude-haiku-5-5";

async function siteWith(over: { chatModel?: typeof SONNET | typeof HAIKU; suggestionModel?: typeof SONNET | typeof HAIKU } = {}) {
  const account = await makeAccount({ plan: "starter" });
  const site = await makeSite(account.id, { baseUrl: "https://example.com", ...over });
  const u = await makeUser();
  await makeMembership(account.id, u.id);
  current.user = { id: u.id, email: u.email, emailVerified: true };
  return { account, site };
}

const modelsOf = async (id: string) => {
  const [s] = await db.select().from(sites).where(eq(sites.id, id));
  return { chat: s.chatModel, suggestion: s.suggestionModel };
};

const form = (models: { chatModel?: string; suggestionModel?: string }) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({
    botName: "Mila",
    accentColor: "#112233",
    corner: "bottom-right",
    defaultLanguage: "en",
    guardrails: "",
    personality: "friendly",
    personalityNotes: "",
    allowedOrigins: "https://example.com",
    proactivity: "active",
    ...models,
  })) {
    f.set(k, v);
  }
  return f;
};

describe("model settings", () => {
  it("start empty (the server default), save either model, refuse others, and drop cached suggestions", async () => {
    const { site } = await siteWith();
    expect(await modelsOf(site.id)).toEqual({ chat: null, suggestion: null });
    await db.insert(promptCache).values({ siteId: site.id, urlKey: "https://example.com/", kind: "question", language: "en", text: "t", question: "q", model: SONNET });

    expect(await saveSettingsAction(site.id, {}, form({ chatModel: HAIKU, suggestionModel: HAIKU }))).toEqual({ saved: true });
    expect(await modelsOf(site.id)).toEqual({ chat: HAIKU, suggestion: HAIKU });
    expect(await db.select().from(promptCache)).toHaveLength(0);

    expect(await saveSettingsAction(site.id, {}, form({ chatModel: "claude-opus-5-5" }))).toEqual({ error: "Choose a model for chat replies" });
    expect(await saveSettingsAction(site.id, {}, form({ suggestionModel: "gpt" }))).toEqual({ error: "Choose a model for suggestions" });
    // A save without the fields leaves them as they are.
    expect(await saveSettingsAction(site.id, {}, form({}))).toEqual({ saved: true });
    expect(await modelsOf(site.id)).toEqual({ chat: HAIKU, suggestion: HAIKU });
    expect(await saveSettingsAction(site.id, {}, form({ chatModel: SONNET }))).toEqual({ saved: true });
    expect(await modelsOf(site.id)).toEqual({ chat: SONNET, suggestion: HAIKU });
  });

  it("the database refuses any other model", async () => {
    const { site } = await siteWith();
    await expect(db.update(sites).set({ chatModel: "claude-opus-5-5" as never }).where(eq(sites.id, site.id))).rejects.toThrow();
    await expect(db.update(sites).set({ suggestionModel: "x" as never }).where(eq(sites.id, site.id))).rejects.toThrow();
  });

  it("are in the Settings page, with the model in effect checked", async () => {
    const { site } = await siteWith({ suggestionModel: HAIKU });
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("AI model for chat replies");
    expect(html).toContain("AI model for suggestions");
    // Chat has no choice stored: the server default (Sonnet) is the one checked.
    const checked = (name: string) => [...html.matchAll(new RegExp(`<input[^>]*name="${name}"[^>]*>`, "g"))].filter((m) => m[0].includes('checked=""')).map((m) => /value="([^"]+)"/.exec(m[0])?.[1]);
    expect(checked("chatModel")).toEqual([SONNET]);
    expect(checked("suggestionModel")).toEqual([HAIKU]);
  });
});

describe("model in the test chat", () => {
  it("uses the site's model, and an override for one reply, and says what each reply cost", async () => {
    const { site } = await siteWith({ chatModel: HAIKU });
    const mine = await testChat({ siteId: site.id, userId: "u1", message: "hi", history: [] });
    if ("error" in mine) throw new Error(mine.error);
    expect(model.requests[0].model).toBe(HAIKU);
    expect(mine.model).toBe(HAIKU);
    expect(mine.costMicros).toBe(0); // the fake model reports no tokens

    const tried = await testChat({ siteId: site.id, userId: "u1", message: "hi", history: [], model: SONNET });
    if ("error" in tried) throw new Error(tried.error);
    expect(model.requests[1].model).toBe(SONNET);
    expect(tried.model).toBe(SONNET);
    expect((await modelsOf(site.id)).chat).toBe(HAIKU);
  });

  it("the action passes the override on, refuses an unknown model, and the page offers it", async () => {
    const { site } = await siteWith();
    const out = await testChatAction(site.id, { message: "hi", history: [], model: HAIKU });
    if ("error" in out) throw new Error(out.error);
    expect(out.reply).toMatchObject({ model: HAIKU, costMicros: 0 });
    expect(model.requests[0].model).toBe(HAIKU);

    expect(await testChatAction(site.id, { message: "hi", history: [], model: "claude-opus-5-5" })).toEqual({
      error: "Choose one of the models.",
    });
    expect(model.requests).toHaveLength(1);

    const html = renderToStaticMarkup(await TestAssistantPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("Try with model");
    expect(html).toContain("Your setting (Claude Sonnet 5.5)");
    expect(html).toContain("model: <strong>Claude Sonnet 5.5</strong>");
  });

  it("a test reply that spent the output limit on nothing fails but is still billed", async () => {
    const { site } = await siteWith();
    model.fail = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await testChat({ siteId: site.id, userId: "u1", message: "hi", history: [] });
    expect(out).toEqual({ error: expect.stringContaining("couldn't reply") });
    const [event] = await db.select().from(usageEvents);
    // Haiku: 8000 * 0.10 + 2000 * 0.50
    expect(event).toMatchObject({ kind: "test_chat", model: HAIKU, costMicros: 1800 });
    errors.mockRestore();
  });
});

describe("suggestions", () => {
  const usage = { inputTokens: 500, outputTokens: 40, cacheReadTokens: 0, cacheWriteTokens: 0 };
  const good = { show: true, text: "Want to know if it suits colour-treated hair?", question: "Does it suit colour-treated hair?" };
  const input = {
    sid: "sid-aaaaaaaa",
    page: {
      url: "https://example.com/product/shampoo",
      title: "Shampoo",
      lang: "en",
      headings: [],
      visibleText: "",
      product: null,
      kind: "product" as const,
    },
    intent: "exploring" as const,
    confidence: 0.8,
  };

  async function withPages(over: { suggestionModel?: typeof HAIKU } = {}) {
    const { site } = await siteWith(over);
    const shampoo = await makeSource(site.id, { kind: "page", title: "Shampoo", url: "https://example.com/product/shampoo", status: "ready" });
    const butter = await makeSource(site.id, { kind: "page", title: "Butter", url: "https://example.com/product/butter", status: "ready" });
    await replaceChunks({ sourceId: shampoo.id, siteId: site.id, texts: ["A gentle shampoo for dry hair."] });
    await replaceChunks({ sourceId: butter.id, siteId: site.id, texts: ["A rich butter for dry ends."] });
    return { site: (await getSiteByPublicKey(site.publicKey))!, shampoo, butter };
  }

  it("are written with the site's suggestion model, the server default when it has none", async () => {
    const callModel = vi.fn(async (_s: string, _i: string, m: string) => ({ content: good, model: m, usage }));
    const { site } = await withPages();
    await offerPrompt(site, input, { callModel });
    expect(callModel.mock.calls[0][2]).toBe(SONNET);

    const haiku = await withPages({ suggestionModel: HAIKU });
    await offerPrompt(haiku.site, input, { callModel });
    expect(callModel.mock.calls[1][2]).toBe(HAIKU);
    const [row] = await db.select().from(promptCache).where(eq(promptCache.siteId, haiku.site.id));
    expect(row.model).toBe(HAIKU);
  });

  it("a crawled page whose text changes drops only its own suggestions; the owner's knowledge drops them all", async () => {
    const { site, shampoo } = await withPages();
    const cached = (urlKey: string) => ({ siteId: site.id, urlKey, kind: "question" as const, language: "en", text: "t", question: "q", model: SONNET });
    await db.insert(promptCache).values([
      cached("https://example.com/product/shampoo"),
      { ...cached("https://example.com/product/shampoo"), language: "el" },
      cached("https://example.com/product/butter"),
    ]);

    await replaceChunks({ sourceId: shampoo.id, siteId: site.id, texts: ["A gentle shampoo, now with argan."] });
    const left = await db.select().from(promptCache).where(eq(promptCache.siteId, site.id));
    expect(left.map((r) => r.urlKey)).toEqual(["https://example.com/product/butter"]);

    const note = await makeSource(site.id, { kind: "text", title: "Shipping", status: "ready" });
    await replaceChunks({ sourceId: note.id, siteId: site.id, texts: ["We ship to Cyprus."] });
    expect(await db.select().from(promptCache).where(eq(promptCache.siteId, site.id))).toHaveLength(0);
  });
});
