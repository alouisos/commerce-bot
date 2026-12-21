import { and, cosineDistance, count, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { kbChunks, kbSources } from "@/db/schema";
import { getEmbedder } from "@/lib/ai/embed";
import { sourceBias, type SourceWeight } from "@/lib/chat/sources";

export type KnowledgeHit = {
  sourceId: string;
  kind: "document" | "image" | "text" | "page";
  title: string;
  caption: string | null;
  url: string | null;
  content: string;
  score: number;
};

/** Sites with up to this many chunks are searched exactly (a few ms), bigger ones through the index. */
export const EXACT_SEARCH_MAX_CHUNKS = 20_000;

/** Anything that can open a transaction: the db, or an outer transaction (tests). */
type Executor = Pick<typeof db, "transaction">;

/**
 * Best chunk rows first, one per source, at most k. `score` stays the cosine similarity; a source weight
 * (answer sources) only adds a bias for ordering. At weight 0 this is a plain sort by similarity.
 */
export function rankHits<R extends Omit<KnowledgeHit, "score"> & { score: number | string }>(
  rows: R[],
  k: number,
  weight: SourceWeight = 0,
): KnowledgeHit[] {
  const ranked = rows.map((r) => ({ ...r, score: Number(r.score) }));
  if (weight === 0) ranked.sort((a, b) => b.score - a.score);
  else ranked.sort((a, b) => b.score + sourceBias(b.kind, weight) - (a.score + sourceBias(a.kind, weight)));

  const seen = new Set<string>();
  const hits: KnowledgeHit[] = [];
  for (const r of ranked) {
    if (seen.has(r.sourceId)) continue;
    seen.add(r.sourceId);
    hits.push(r);
    if (hits.length === k) break;
  }
  return hits;
}

/**
 * Several ranked lists as one: each list in turn gives its best source not taken yet, at most k in all.
 * Unlike a single sort by score this keeps every query represented, so a list whose scores run a little lower
 * (a query with more words), or that starts with the same sources as another, is not crowded out.
 */
export function interleaveHits(lists: KnowledgeHit[][], k: number): KnowledgeHit[] {
  const seen = new Set<string>();
  const hits: KnowledgeHit[] = [];
  const next = lists.map(() => 0);
  let added = true;
  while (added && hits.length < k) {
    added = false;
    for (let l = 0; l < lists.length && hits.length < k; l++) {
      const list = lists[l];
      while (next[l] < list.length && seen.has(list[next[l]].sourceId)) next[l]++;
      const h = list[next[l]];
      if (!h) continue;
      seen.add(h.sourceId);
      hits.push(h);
      added = true;
    }
  }
  return hits;
}

/**
 * Top-k ready, non-excluded sources of a site by cosine similarity; chunks of one source collapse to the best.
 * With a source weight other than 0 a bigger pool is read, so the favoured side can move up from below the cut.
 * Several queries are embedded in one request and searched separately; their results are interleaved.
 */
export async function searchKnowledge(
  siteId: string,
  query: string | string[],
  k = 6,
  executor: Executor = db,
  opts: { weight?: SourceWeight } = {},
): Promise<KnowledgeHit[]> {
  const weight = opts.weight ?? 0;
  const pool = weight === 0 ? k * 4 : k * 8;
  const queries = typeof query === "string" ? [query] : query;
  const vectors = await getEmbedder().embed(queries, "query");
  const lists = await executor.transaction(async (tx) => {
    // Most sites are small: rank all of their chunks exactly. `+ 0` keeps the planner off the shared
    // HNSW index, which (being approximate and shared by every site) can return nothing for a small site
    // next to a big one. Only big sites use the index, with iterative scan.
    const [{ n }] = await tx.select({ n: count() }).from(kbChunks).where(eq(kbChunks.siteId, siteId));
    const exact = n <= EXACT_SEARCH_MAX_CHUNKS;
    // HNSW returns its ef_search nearest candidates before the site filter applies, so a small site
    // among big ones can get nothing back. Iterative scan keeps scanning until enough rows pass the
    // filter (pgvector >= 0.8). relaxed_order may return rows slightly out of order: re-sorted below.
    // The scan also stops once it uses work_mem × scan_mem_multiplier (default 1 × 4 MB, about 1,000
    // 1024-dim vectors), which a big neighbouring site can exhaust first; allow 8×.
    await tx.execute(
      sql`SELECT set_config('hnsw.iterative_scan', 'relaxed_order', true), set_config('hnsw.ef_search', '100', true),
        set_config('hnsw.scan_mem_multiplier', '8', true)`,
    );
    const out: KnowledgeHit[][] = [];
    for (const qv of vectors) {
      const distance = cosineDistance(kbChunks.embedding, qv);
      const rows = await tx
        .select({
          sourceId: kbSources.id,
          kind: kbSources.kind,
          title: kbSources.title,
          caption: kbSources.caption,
          url: kbSources.url,
          content: kbChunks.content,
          score: sql<number>`1 - (${distance})`,
        })
        .from(kbChunks)
        .innerJoin(kbSources, eq(kbChunks.sourceId, kbSources.id))
        .where(
          and(
            eq(kbChunks.siteId, siteId),
            eq(kbSources.siteId, siteId),
            eq(kbSources.status, "ready"),
            eq(kbSources.excluded, false),
          ),
        )
        .orderBy(exact ? sql`(${distance}) + 0` : distance)
        .limit(pool);
      out.push(rankHits(rows, k, weight));
    }
    return out;
  });
  return lists.length === 1 ? lists[0] : interleaveHits(lists, k);
}
