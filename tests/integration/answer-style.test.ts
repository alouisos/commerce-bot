import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";

const current = vi.hoisted(() => ({ user: { id: "", email: "", emailVerified: true } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
// The fake model, with every request kept so the system prompt can be checked.
const requests = vi.hoisted(() => [] as { system: string }[]);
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
import { promptCache, sites } from "@/db/schema";
import { testChat } from "@/lib/chat/test-chat";
import { updateSiteSettings } from "@/lib/site-settings";
import { saveSettingsAction } from "@/app/app/sites/[siteId]/settings/actions";
import { testChatAction } from "@/app/app/sites/[siteId]/ask/test/actions";
import TestAssistantPage from "@/app/app/sites/[siteId]/ask/test/page";
import SettingsPage from "@/app/app/sites/[siteId]/settings/page";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";

beforeEach(async () => {
  await resetDb();
  requests.length = 0;
});

const SALES = "- Be a confident, warm sales assistant.";
const NOT_SURE = "say you're not sure and suggest contacting the shop";

async function siteWith(answerStyle?: "sales" | "factual") {
  const account = await makeAccount({ plan: "starter" });
  const site = await makeSite(account.id, { baseUrl: "https://shop.example", ...(answerStyle ? { answerStyle } : {}) });
  const u = await makeUser();
  await makeMembership(account.id, u.id);
  current.user = { id: u.id, email: u.email, emailVerified: true };
  return { account, site };
}

const styleOf = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0].answerStyle;

describe("answer style setting", () => {
  const form = (style: string | null) => {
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
    if (style !== null) f.set("answerStyle", style);
    return f;
  };

  it("defaults to sales-focused, saves either style, refuses anything else, and drops cached suggestions", async () => {
    const { site } = await siteWith();
    expect(await styleOf(site.id)).toBe("sales");
    await db.insert(promptCache).values({ siteId: site.id, urlKey: "https://shop.example/", kind: "question", language: "en", text: "t", question: "q", model: "m" });

    expect(await saveSettingsAction(site.id, {}, form("factual"))).toEqual({ saved: true });
    expect(await styleOf(site.id)).toBe("factual");
    expect(await db.select().from(promptCache)).toHaveLength(0);

    expect(await saveSettingsAction(site.id, {}, form("pushy"))).toEqual({ error: "Choose an answer style" });
    expect(await styleOf(site.id)).toBe("factual");
    // A save without the field leaves it as it is.
    expect(await saveSettingsAction(site.id, {}, form(null))).toEqual({ saved: true });
    expect(await styleOf(site.id)).toBe("factual");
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
      answerStyle: "sales",
    });
    expect(await styleOf(site.id)).toBe("sales");
  });

  it("only a member of the site's account can change it", async () => {
    const { site } = await siteWith();
    await siteWith(); // signs in as a member of another account
    await expect(saveSettingsAction(site.id, {}, form("factual"))).rejects.toThrow();
    expect(await styleOf(site.id)).toBe("sales");
  });

  it("the database refuses any other style", async () => {
    const { site } = await siteWith();
    await expect(db.update(sites).set({ answerStyle: "pushy" as never }).where(eq(sites.id, site.id))).rejects.toThrow();
  });

  it("is in the Settings page, with the site's style checked and help for each", async () => {
    const { site } = await siteWith("factual");
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("Answer style");
    expect(html).toContain("Sales-focused (recommended)");
    expect(html).toContain("Strictly factual");
    expect(html).toContain("tells visitors when it isn&#x27;t sure");
    expect(html).toMatch(/value="factual" checked=""|checked="" value="factual"/);
    expect(html).not.toMatch(/value="sales" checked=""|checked="" value="sales"/);
  });
});

describe("answer style in the test chat", () => {
  it("uses the site's style, and an override for one reply without changing the setting", async () => {
    const { site } = await siteWith();
    const mine = await testChat({ siteId: site.id, userId: "u1", message: "hi", history: [] });
    if ("error" in mine) throw new Error(mine.error);
    expect(mine.answerStyle).toBe("sales");
    expect(requests[0].system).toContain(SALES);
    expect(requests[0].system).not.toContain(NOT_SURE);

    const tried = await testChat({ siteId: site.id, userId: "u1", message: "hi", history: [], answerStyle: "factual" });
    if ("error" in tried) throw new Error(tried.error);
    expect(tried.answerStyle).toBe("factual");
    expect(requests[1].system).toContain(NOT_SURE);
    expect(requests[1].system).not.toContain(SALES);
    expect(await styleOf(site.id)).toBe("sales");
  });

  it("the action passes the override on, refuses an unknown style, and the page offers it", async () => {
    const { site } = await siteWith("factual");
    const out = await testChatAction(site.id, { message: "hi", history: [], answerStyle: "sales" });
    if ("error" in out) throw new Error(out.error);
    expect(out.reply.answerStyle).toBe("sales");
    expect(requests[0].system).toContain(SALES);
    expect(await styleOf(site.id)).toBe("factual");

    expect(await testChatAction(site.id, { message: "hi", history: [], answerStyle: "pushy" })).toEqual({
      error: "Choose one of the answer styles.",
    });
    expect(requests).toHaveLength(1);

    const html = renderToStaticMarkup(await TestAssistantPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("Try with answer style");
    expect(html).toContain("Your setting (Strictly factual)");
    expect(html).toContain("answer style: <strong>Strictly factual</strong>");
  });
});
