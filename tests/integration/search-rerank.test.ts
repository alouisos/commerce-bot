import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Reranker } from "@/lib/ai/rerank";

const reranker = vi.hoisted(() => ({ override: null as null | Reranker, queries: [] as string[] }));
vi.mock("@/lib/ai/rerank", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/rerank")>();
  return {
    ...actual,
    getReranker: (): Reranker => ({
      rerank: (query, passages) => {
        reranker.queries.push(query);
        return (reranker.override ?? actual.fakeReranker).rerank(query, passages);
      },
    }),
  };
});

import { replaceChunks } from "@/lib/kb/store";
import { RERANK_FLOOR, searchKnowledge } from "@/lib/kb/search";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite, makeSource } from "../helpers/factories";

describe("reranked knowledge search", () => {
  beforeEach(async () => {
    await resetDb();
    reranker.override = null;
    reranker.queries = [];
  });

  async function setup() {
    const site = await makeSite((await makeAccount()).id);
    const texts = { oil: "Argan oil hair routine", shipping: "Shipping takes 3 days", returns: "Returns within 14 days" };
    for (const [title, text] of Object.entries(texts)) {
      const src = await makeSource(site.id, { title });
      await replaceChunks({ sourceId: src.id, siteId: site.id, texts: [text] });
    }
    return site;
  }
  const scoreBy = (scores: Record<string, number>): Reranker => ({
    rerank: async (_q, passages) => passages.map((p) => Object.entries(scores).find(([word]) => p.includes(word))?.[1] ?? 0),
  });

  it("orders by the reranker's relevance, which becomes the score, and drops what it finds off-topic", async () => {
    const site = await setup();
    reranker.override = scoreBy({ Shipping: 0.9, Argan: 0.6, Returns: RERANK_FLOOR - 0.01 });
    const hits = await searchKnowledge(site.id, "argan oil hair", 6, undefined, { rerank: true });
    expect(hits.map((h) => [h.title, h.score])).toEqual([
      ["shipping", 0.9],
      ["oil", 0.6],
    ]);
    expect(hits[0]).not.toHaveProperty("language");
  });

  it("judges against the rewritten question when there is one, and the query when there is none", async () => {
    const site = await setup();
    await searchKnowledge(site.id, "yes", 6, undefined, { rerank: true, rerankQuery: Promise.resolve("how long does shipping take") });
    await searchKnowledge(site.id, "yes", 6, undefined, { rerank: true, rerankQuery: Promise.resolve(null) });
    await searchKnowledge(site.id, "yes", 6, undefined, { rerank: true, rerankQuery: Promise.reject(new Error("slow")) });
    expect(reranker.queries).toEqual(["how long does shipping take", "yes", "yes"]);
  });

  it("goes on with the similarity order, nothing dropped, when the reranker fails", async () => {
    const site = await setup();
    reranker.override = { rerank: async () => Promise.reject(new Error("Voyage rerank failed: 429")) };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const hits = await searchKnowledge(site.id, "argan oil hair", 6, undefined, { rerank: true });
    expect(errors).toHaveBeenCalledOnce();
    errors.mockRestore();
    expect(hits).toHaveLength(3);
    expect(hits[0].title).toBe("oil");
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it("does not call the reranker unless asked", async () => {
    const site = await setup();
    await searchKnowledge(site.id, "argan oil hair");
    expect(reranker.queries).toEqual([]);
  });
});
