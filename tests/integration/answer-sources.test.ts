import { beforeEach, describe, expect, it, vi } from "vitest";
import { count, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

const current = vi.hoisted(() => ({ user: { id: "", email: "", emailVerified: true } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The fake model, with every request kept so the prompt and context can be checked.
const requests = vi.hoisted(() => [] as { system: string; context: string; history: unknown[]; message: string }[]);
vi.mock("@/lib/chat/model", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/chat/model")>();
  return {
    ...mod,
    streamModelReply: (req: Parameters<typeof mod.streamModelReply>[0]) => {
      requests.push(req);
      return mod.streamModelReply(req);
    },
  };
});

import { db } from "@/db/client";
import {
  contacts,
  conversations,
  kbSources,
  leads,
  messages,
  monthlyUsage,
  promptCache,
  promptImpressions,
  sites,
  usageEvents,
} from "@/db/schema";
import { sourceRule } from "@/lib/chat/sources";
import { TEST_CHAT_ERRORS, testChat } from "@/lib/chat/test-chat";
import { searchKnowledge } from "@/lib/kb/search";
import { replaceChunks } from "@/lib/kb/store";
import { updateSiteSettings } from "@/lib/site-settings";
import { getMonthUsage } from "@/lib/usage/meter";
import { saveSettingsAction } from "@/app/app/sites/[siteId]/settings/actions";
import { testChatAction } from "@/app/app/sites/[siteId]/ask/test/actions";
import TestAssistantPage from "@/app/app/sites/[siteId]/ask/test/page";
import SettingsPage from "@/app/app/sites/[siteId]/settings/page";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeSource, makeUser } from "../helpers/factories";

beforeEach(async () => {
  await resetDb();
  requests.length = 0;
});

/**
 * A shop whose knowledge base note matches "argan oil shampoo" exactly and whose website page matches it a
 * little less (cosine 1 against 0.87 with the test embedder): the note wins unless the website comes first.
 */
async function shop(sourceWeight = 0, accountOpts: Parameters<typeof makeAccount>[0] = { plan: "starter" }) {
  const account = await makeAccount(accountOpts);
  const site = await makeSite(account.id, { baseUrl: "https://shop.example", sourceWeight });
  const note = await makeSource(site.id, { kind: "text", title: "Shampoo note" });
  await replaceChunks({ sourceId: note.id, siteId: site.id, texts: ["argan oil shampoo"] });
  const [page] = await db
    .insert(kbSources)
    .values({ siteId: site.id, kind: "page", title: "Shampoo page", url: "https://shop.example/shampoo", status: "ready" })
    .returning();
  await replaceChunks({ sourceId: page.id, siteId: site.id, texts: ["argan oil shampoo price"] });
  return { account, site, note, page };
}

async function member(accountId: string) {
  const u = await makeUser();
  await makeMembership(accountId, u.id);
  current.user = { id: u.id, email: u.email, emailVerified: true };
  return u;
}

const titles = (hits: { title: string }[]) => hits.map((h) => h.title);

describe("knowledge search with answer sources", () => {
  it("balanced gives exactly the default search's results", async () => {
    const { site } = await shop();
    const plain = await searchKnowledge(site.id, "argan oil shampoo");
    expect(await searchKnowledge(site.id, "argan oil shampoo", 6, undefined, { weight: 0 })).toEqual(plain);
    expect(titles(plain)).toEqual(["Shampoo note", "Shampoo page"]);
    expect(plain[0].score).toBeGreaterThan(plain[1].score);
  });

  it("website first puts the page ahead; leaning or the knowledge base side keep the note first", async () => {
    const { site } = await shop();
    const order = async (weight: -2 | -1 | 1 | 2) => titles(await searchKnowledge(site.id, "argan oil shampoo", 6, undefined, { weight }));
    expect(await order(2)).toEqual(["Shampoo page", "Shampoo note"]);
    expect(await order(1)).toEqual(["Shampoo note", "Shampoo page"]);
    expect(await order(-1)).toEqual(["Shampoo note", "Shampoo page"]);
    expect(await order(-2)).toEqual(["Shampoo note", "Shampoo page"]);
  });
});

describe("answer sources setting", () => {
  const form = (weight: string | null) => {
    const f = new FormData();
    for (const [k, v] of Object.entries({
      botName: "Mila",
      accentColor: "#112233",
      corner: "bottom-right",
      defaultLanguage: "en",
      guardrails: "",
      personality: "friendly",
      personalityNotes: "",
      allowedOrigins: "https://shop.example",
      proactivity: "active",
    })) {
      f.set(k, v);
    }
    if (weight !== null) f.set("sourceWeight", weight);
    return f;
  };
  const weightOf = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0].sourceWeight;

  it("defaults to balanced, saves each step, refuses anything else, and drops cached suggestions", async () => {
    const { account, site } = await shop();
    await member(account.id);
    expect(await weightOf(site.id)).toBe(0);
    await db.insert(promptCache).values({ siteId: site.id, urlKey: "https://shop.example/", kind: "question", language: "en", text: "t", question: "q", model: "m" });

    expect(await saveSettingsAction(site.id, {}, form("-2"))).toEqual({ saved: true });
    expect(await weightOf(site.id)).toBe(-2);
    expect(await db.select().from(promptCache)).toHaveLength(0);
    expect(await saveSettingsAction(site.id, {}, form("1"))).toEqual({ saved: true });
    expect(await weightOf(site.id)).toBe(1);

    expect(await saveSettingsAction(site.id, {}, form("3"))).toEqual({ error: "Choose where answers come from" });
    expect(await saveSettingsAction(site.id, {}, form("x"))).toEqual({ error: "Choose where answers come from" });
    expect(await weightOf(site.id)).toBe(1);
    // A save without the field leaves it as it is.
    await updateSiteSettings(site.id, {
      botName: "Mila",
      accentColor: "#112233",
      corner: "bottom-right",
      defaultLanguage: "en",
      guardrails: "",
      personality: "friendly",
      personalityNotes: "",
      greetings: [],
      allowedOrigins: [],
      proactivity: "active",
    });
    expect(await weightOf(site.id)).toBe(1);
  });

  it("the database refuses a weight outside -2..2", async () => {
    const { site } = await shop();
    await expect(db.update(sites).set({ sourceWeight: 5 }).where(eq(sites.id, site.id))).rejects.toThrow();
  });

  it("is in the Settings page, with the site's step checked", async () => {
    const { account, site } = await shop(-1);
    await member(account.id);
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("Answer sources");
    expect(html).toContain("Knowledge base leaning");
    expect(html).toMatch(/value="-1" checked=""|checked="" value="-1"/);
  });
});

describe("test chat", () => {
  const ask = (siteId: string, userId: string, message: string, extra: Partial<Parameters<typeof testChat>[0]> = {}) =>
    testChat({ siteId, userId, message, history: [], ...extra });

  async function rowCounts() {
    const n = async (t: typeof conversations | typeof messages | typeof contacts | typeof leads | typeof promptImpressions) =>
      Number((await db.select({ n: count() }).from(t))[0].n);
    return {
      conversations: await n(conversations),
      messages: await n(messages),
      contacts: await n(contacts),
      leads: await n(leads),
      promptImpressions: await n(promptImpressions),
    };
  }

  it("answers like the live chat, saves nothing, and meters only the owner AI budget", async () => {
    const { account, site } = await shop();
    const out = await ask(site.id, "u1", "argan oil shampoo", {
      history: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello! How can I help?" },
      ],
    });
    if ("error" in out) throw new Error(out.error);
    expect(out.answer).toBe("Test reply about: argan oil shampoo.");
    expect(out.sourceWeight).toBe(0);
    expect(out.sources).toEqual([
      { title: "Shampoo note", url: null, origin: "knowledge", score: expect.any(Number), relative: 1 },
      { title: "Shampoo page", url: "https://shop.example/shampoo", origin: "website", score: expect.any(Number), relative: expect.any(Number) },
    ]);
    expect(out.sources[1].relative).toBeLessThan(1);

    // The same prompt as a visitor gets: the site's system prompt, the history, labelled knowledge and a PAGE.
    expect(requests).toHaveLength(1);
    expect(requests[0].system).toContain(`You are ${site.botName}, the assistant on the website of ${site.name}.`);
    expect(requests[0].history).toEqual([
      { role: "user", content: "Hi" },
      { role: "assistant", content: "Hello! How can I help?" },
    ]);
    expect(requests[0].context).toContain("PAGE\nURL: https://shop.example");
    expect(requests[0].context).toContain("Shop knowledge base: Shampoo note");
    expect(requests[0].context).toContain("Website page: [Shampoo page](https://shop.example/shampoo)");

    expect(await rowCounts()).toEqual({ conversations: 0, messages: 0, contacts: 0, leads: 0, promptImpressions: 0 });
    expect((await getMonthUsage(account.id)).conversations).toBe(0);
    expect((await db.select().from(monthlyUsage))[0]).toMatchObject({ conversations: 0, aiCostMicros: 0 });
    const events = await db.select().from(usageEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "test_chat", siteId: site.id, accountId: account.id });
  });

  it("uses the site's answer sources, and an override for one reply without changing the setting", async () => {
    const { site } = await shop(-2);
    const mine = await ask(site.id, "u1", "argan oil shampoo");
    if ("error" in mine) throw new Error(mine.error);
    expect(mine.sourceWeight).toBe(-2);
    expect(requests[0].system).toContain(sourceRule(-2)!);
    expect(mine.sources.map((s) => s.title)).toEqual(["Shampoo note", "Shampoo page"]);

    const tried = await ask(site.id, "u1", "argan oil shampoo", { sourceWeight: 2 });
    if ("error" in tried) throw new Error(tried.error);
    expect(tried.sourceWeight).toBe(2);
    expect(requests[1].system).toContain(sourceRule(2)!);
    expect(requests[1].system).not.toContain(sourceRule(-2)!);
    expect(tried.sources.map((s) => s.title)).toEqual(["Shampoo page", "Shampoo note"]);
    expect((await db.select().from(sites).where(eq(sites.id, site.id)))[0].sourceWeight).toBe(-2);
  });

  it("pretends the visitor is on a chosen crawled page, and refuses one that isn't the site's", async () => {
    const { site, page } = await shop();
    const other = await shop();
    const out = await ask(site.id, "u1", "how much?", { pageId: page.id });
    expect(out).not.toHaveProperty("error");
    expect(requests[0].context).toContain("PAGE\nURL: https://shop.example/shampoo\nTitle: Shampoo page");
    expect(requests[0].context).toContain("Visible text:\nargan oil shampoo price");
    expect(await ask(site.id, "u1", "how much?", { pageId: other.page.id })).toEqual({ error: TEST_CHAT_ERRORS.page });
    expect(await ask(site.id, "u1", "how much?", { pageId: "not-a-uuid" })).toEqual({ error: TEST_CHAT_ERRORS.page });
  });

  it("is paused when the owner AI budget is used up, and limited per user", async () => {
    const expired = await shop(0, { plan: "trial", trialEndsAt: new Date(Date.now() - 1000) });
    expect(await ask(expired.site.id, "u1", "hi")).toEqual({ error: TEST_CHAT_ERRORS.blocked });
    expect(requests).toHaveLength(0);

    const { site } = await shop();
    for (let i = 0; i < 60; i++) expect(await ask(site.id, "u-a", "hi")).not.toHaveProperty("error");
    expect(await ask(site.id, "u-a", "hi")).toEqual({ error: TEST_CHAT_ERRORS.rate });
    expect(await ask(site.id, "u-b", "hi")).not.toHaveProperty("error");
  });

  it("refuses an empty or too long message without calling the model", async () => {
    const { site } = await shop();
    expect(await ask(site.id, "u1", "  ")).toEqual({ error: TEST_CHAT_ERRORS.empty });
    expect(await ask(site.id, "u1", "x".repeat(2001))).toEqual({ error: TEST_CHAT_ERRORS.long });
    expect(requests).toHaveLength(0);
  });
});

describe("testChatAction", () => {
  const form = (message: string, fields: Record<string, string> = {}) => {
    const f = new FormData();
    f.set("message", message);
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };

  it("404s for another account's site", async () => {
    const { site } = await shop();
    const stranger = await makeAccount();
    await member(stranger.id);
    await expect(testChatAction(site.id, { messages: [] }, form("hi"))).rejects.toThrow();
    expect(requests).toHaveLength(0);
  });

  it("appends the reply to the thread the page holds, with the answer sources it was written with", async () => {
    const { account, site } = await shop();
    await member(account.id);
    const first = await testChatAction(site.id, { messages: [] }, form("argan oil shampoo", { sourceWeight: "2" }));
    expect(first.error).toBeUndefined();
    expect(first.messages).toHaveLength(2);
    expect(first.messages[1]).toMatchObject({ role: "assistant", sourceWeight: 2 });
    expect(first.messages[1].sources?.[0]).toMatchObject({ title: "Shampoo page", origin: "website" });

    const second = await testChatAction(site.id, first, form("and the price?"));
    expect(second.messages).toHaveLength(4);
    expect(second.messages[3].sourceWeight).toBe(0);
    expect(requests[1].history).toEqual([
      { role: "user", content: "argan oil shampoo" },
      { role: "assistant", content: "Test reply about: argan oil shampoo." },
    ]);
    expect(Number((await db.select({ n: count() }).from(conversations))[0].n)).toBe(0);
  });

  it("refuses an answer-sources value that isn't one of the steps", async () => {
    const { account, site } = await shop();
    await member(account.id);
    const out = await testChatAction(site.id, { messages: [] }, form("hi", { sourceWeight: "7" }));
    expect(out).toEqual({ messages: [], error: "Choose one of the answer sources.", draft: "hi" });
    expect(requests).toHaveLength(0);
  });

  it("the page shows the two Ask tabs, the page picker and the override", async () => {
    const { account, site } = await shop(1);
    await member(account.id);
    const html = renderToStaticMarkup(await TestAssistantPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("Conversation insights");
    expect(html).toContain("Test the assistant");
    expect(html).toContain(`href="/app/sites/${site.id}/ask"`);
    expect(html).toContain("Pretend the visitor is on");
    expect(html).toContain("https://shop.example/shampoo");
    expect(html).toContain("Your setting (Website leaning)");
    expect(html).not.toContain("paused until next month");
  });
});
