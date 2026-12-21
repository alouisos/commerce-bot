import { env } from "@/lib/env";

/** Scores how well each passage answers the query: one number per passage, 0 (unrelated) to 1. */
export interface Reranker {
  rerank(query: string, passages: string[]): Promise<number[]>;
}

/** A visitor is waiting: past this the search goes on with the order it had. */
export const RERANK_TIMEOUT_MS = 2500;

function words(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

/**
 * Deterministic test reranker: how much of the shorter of the two (query or passage, by distinct words)
 * the other contains. Test passages are a few words long, so the share of the query alone would sink them.
 */
export const fakeReranker: Reranker = {
  async rerank(query, passages) {
    const q = words(query);
    return passages.map((p) => {
      const w = words(p);
      if (q.size === 0 || w.size === 0) return 0;
      let n = 0;
      for (const t of q) if (w.has(t)) n++;
      return n / Math.min(q.size, w.size);
    });
  },
};

export function voyageReranker(apiKey: string, timeoutMs = RERANK_TIMEOUT_MS): Reranker {
  return {
    async rerank(query, passages) {
      if (passages.length === 0) return [];
      const res = await fetch("https://api.voyageai.com/v1/rerank", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "rerank-2.5", query, documents: passages, truncation: true }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Voyage rerank failed: ${res.status}`);
      const json = (await res.json()) as { data: Array<{ index: number; relevance_score: number }> };
      const scores = new Array<number>(passages.length).fill(0);
      for (const d of json.data) scores[d.index] = d.relevance_score;
      return scores;
    },
  };
}

export function getReranker(): Reranker {
  if (env.FAKE_EMBEDDINGS) return fakeReranker;
  return voyageReranker(env.VOYAGE_API_KEY!);
}
