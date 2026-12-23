import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

// The fake model, with every request kept so the prompt and context can be checked; and the knowledge
// search, with every query kept.
const requests = vi.hoisted(() => [] as { system: string; context: string }[]);
const queries = vi.hoisted(() => [] as string[]);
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
vi.mock("@/lib/kb/search", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/kb/search")>();
  return {
    ...mod,
    searchKnowledge: (siteId: string, query: string, ...rest: unknown[]) => {
      queries.push(query);
      return (mod.searchKnowledge as (...a: unknown[]) => unknown)(siteId, query, ...rest);
    },
  };
});

import { db } from "@/db/client";
import { kbSources, sites } from "@/db/schema";
import { answerAsVisitor, snapshotLevers } from "@/lib/chat/answer-as-visitor";
import { replaceChunks } from "@/lib/kb/store";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite, makeSource } from "../helpers/factories";

beforeEach(async () => {
  await resetDb();
  requests.length = 0;
  queries.length = 0;
});

async function shop() {
  const account = await makeAccount({ plan: "starter" });
  const site = await makeSite(account.id, { baseUrl: "https://shop.example", guardrails: "Never mention discounts." });
  const note = await makeSource(site.id, { kind: "text", title: "Shampoo note" });
  await replaceChunks({ sourceId: note.id, siteId: site.id, texts: ["argan oil shampoo"] });
  return site;
}

describe("answerAsVisitor", () => {
  it("guardrails override reaches the system prompt and the site row is unchanged", async () => {
    const site = await shop();
    const out = await answerAsVisitor(site, {
      message: "argan oil shampoo",
      history: [],
      pageId: null,
      overrides: { guardrails: "Always ask about hair colour first." },
    });
    expect("error" in out).toBe(false);
    expect(requests[0].system).toContain("Always ask about hair colour first.");
    expect(requests[0].system).not.toContain("Never mention discounts.");
    const [row] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(row.guardrails).toBe("Never mention discounts.");
    expect(snapshotLevers(row).guardrails).toBe("Never mention discounts.");
  });

  it("extraPassages appear first in KNOWLEDGE and in sources", async () => {
    const site = await shop();
    const out = await answerAsVisitor(site, {
      message: "argan oil shampoo",
      history: [],
      pageId: null,
      overrides: { extraPassages: [{ title: "Colour note", content: "Skip the colour line if she never coloured her hair." }] },
    });
    if ("error" in out) throw new Error("unexpected");
    expect(out.reply.sources[0]).toMatchObject({ title: "Colour note", origin: "knowledge", score: 1 });
    expect(out.reply.sources.map((s) => s.title)).toContain("Shampoo note");
    const ctx = requests[0].context;
    expect(ctx.indexOf("Colour note")).toBeGreaterThan(-1);
    expect(ctx.indexOf("Colour note")).toBeLessThan(ctx.indexOf("Shampoo note"));
  });

  it("history is passed so the search query includes earlier turns", async () => {
    const site = await shop();
    await answerAsVisitor(site, {
      message: "never",
      history: [
        { role: "user", content: "Which shampoo for my hair?" },
        { role: "assistant", content: "Have you coloured your hair?" },
      ],
      pageId: null,
    });
    expect(queries[0]).toContain("Which shampoo for my hair?");
    expect(queries[0]).toContain("Have you coloured your hair?");
    expect(queries[0]).toContain("never");
  });

  it("falls back to the home page when the page id no longer exists, or errors by default", async () => {
    const site = await shop();
    const [page] = await db
      .insert(kbSources)
      .values({ siteId: site.id, kind: "page", title: "Gone", url: "https://shop.example/gone", status: "ready" })
      .returning();
    await db.delete(kbSources).where(eq(kbSources.id, page.id));
    const home = await answerAsVisitor(site, { message: "hi", history: [], pageId: page.id, missingPage: "home" });
    if ("error" in home) throw new Error("expected a reply");
    expect(home.reply.page.url).toBe("https://shop.example");
    expect(await answerAsVisitor(site, { message: "hi", history: [], pageId: page.id })).toEqual({ error: "page" });
  });
});
