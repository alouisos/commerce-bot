import { and, cosineDistance, count, eq, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { kbChunks, kbSources } from "@/db/schema";
import { getEmbedder } from "@/lib/ai/embed";
import { getReranker } from "@/lib/ai/rerank";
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

/** The owner's own documents and notes: long ones hold several topics, so they may give more than one passage. */
function isOwnDocument(kind: KnowledgeHit["kind"]): boolean {
  return kind === "document" || kind === "text";
}

/** A chunk row the search may send: a hit before selection, with its page's language when it is a page. */
export type Candidate = Omit<KnowledgeHit, "score"> & { score: number | string; language?: string | null };

export type SelectOptions = {
  k: number;
  /** Answer sources: adds a bias to the favoured side for ordering only. */
  weight?: SourceWeight;
  /** Passages one of the owner's documents or notes may give; pages and images always give one. */
  perDocument?: number;
  /** With a source weight: slots kept for the other side when it has passages that qualify. */
  reserve?: number;
  /** Skip a passage that says nearly the same as one already taken (an old copy of a page, a twin). */
  dedupe?: boolean;
  /** Drop passages scored below this. Only meaningful for reranker scores. */
  floor?: number;
  /** Multiplies the answer sources bias, which is sized for cosine similarity (see RERANK_BIAS_SCALE). */
  biasScale?: number;
  /** The language of the page the visitor is on: when the site has pages in it, other pages give way. */
  language?: string | null;
};

/**
 * Reranker relevance below this is rarely worth sending: measured with scripts/eval-retrieval.mts, half of
 * the passages under it were off-topic and one in ten useful.
 */
export const RERANK_FLOOR = 0.4;

/** Two passages are near-duplicates when they share this much of the wordier one's vocabulary. */
/**
 * The answer sources bias was sized for cosine similarity, where relevant passages sit a few hundredths
 * apart. The reranker spreads them about twice as wide (most between 0.5 and 0.9), so the bias doubles to
 * keep "first" meaning ahead unless clearly less relevant.
 */
export const RERANK_BIAS_SCALE = 2;

const DUPLICATE_OVERLAP = 0.75;
const DUPLICATE_MIN_WORDS = 12;

function wordSet(text: string): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
}

/** Measured against the bigger of the two, so a short note is not a duplicate of a long page that mentions it. */
function nearDuplicate(a: Set<string>, b: Set<string>): boolean {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  // A few words in common say nothing about two short passages.
  if (small.size < DUPLICATE_MIN_WORDS) return false;
  let shared = 0;
  for (const w of small) if (big.has(w)) shared++;
  return shared / big.size >= DUPLICATE_OVERLAP;
}

/**
 * Chooses the passages to send from candidate chunk rows, best first, at most k. `score` stays what the
 * candidate came with (cosine similarity, or the reranker's relevance).
 */
export function selectPassages<R extends Candidate>(rows: R[], o: SelectOptions): (R & { score: number })[] {
  const weight = o.weight ?? 0;
  const perDocument = o.perDocument ?? 1;
  let pool = rows.map((r) => ({ ...r, score: Number(r.score) }));
  if (o.language && pool.some((r) => r.kind === "page" && r.language === o.language)) {
    pool = pool.filter((r) => r.kind !== "page" || !r.language || r.language === o.language);
  }
  if (o.floor !== undefined) pool = pool.filter((r) => r.score >= o.floor!);
  const bias = (r: Candidate) => sourceBias(r.kind, weight) * (o.biasScale ?? 1);
  if (weight === 0) pool.sort((a, b) => b.score - a.score);
  else pool.sort((a, b) => b.score + bias(b) - (a.score + bias(a)));

  const taken = new Map<string, number>();
  const words: Set<string>[] = [];
  const hits: (R & { score: number })[] = [];
  const left: (R & { score: number })[] = [];
  const fits = (r: R & { score: number }): Set<string> | null | false => {
    if ((taken.get(r.sourceId) ?? 0) >= (isOwnDocument(r.kind) ? perDocument : 1)) return false;
    if (!o.dedupe) return null;
    const w = wordSet(r.content);
    return words.some((x) => nearDuplicate(x, w)) ? false : w;
  };
  const take = (r: R & { score: number }, w: Set<string> | null) => {
    taken.set(r.sourceId, (taken.get(r.sourceId) ?? 0) + 1);
    if (w) words.push(w);
    hits.push(r);
  };
  for (const r of pool) {
    if (hits.length === o.k) {
      left.push(r);
      continue;
    }
    const w = fits(r);
    if (w !== false) take(r, w);
  }

  // Answer sources order the passages; they should not shut the other side out when it has good ones.
  const reserve = weight === 0 ? 0 : Math.min(o.reserve ?? 0, o.k);
  if (reserve > 0) {
    const other = (r: Candidate) => sourceBias(r.kind, weight) === 0;
    for (const r of left) {
      if (hits.filter(other).length >= reserve) break;
      if (!other(r)) continue;
      const at = hits.findLastIndex((h) => !other(h));
      if (at === -1) break;
      const [out] = hits.splice(at, 1);
      taken.set(out.sourceId, taken.get(out.sourceId)! - 1);
      const w = fits(r);
      if (w === false) {
        // Does not fit even with the slot freed: put the passage back.
        hits.splice(at, 0, out);
        taken.set(out.sourceId, taken.get(out.sourceId)! + 1);
        continue;
      }
      take(r, w);
    }
  }
  return hits;
}

/**
 * Best chunk rows first, at most k: one per source, or up to `perDocument` for the owner's documents and
 * notes. `score` stays the cosine similarity; a source weight (answer sources) only adds a bias for
 * ordering. At weight 0 this is a plain sort by similarity.
 */
export function rankHits<R extends Omit<KnowledgeHit, "score"> & { score: number | string }>(
  rows: R[],
  k: number,
  weight: SourceWeight = 0,
  perDocument = 1,
): KnowledgeHit[] {
  return selectPassages(rows, { k, weight, perDocument });
}

/**
 * How the writers read the knowledge (chat replies, follow-up emails): reranked, up to four passages of
 * one of the owner's documents, no near-repeats, and two slots kept for the side the answer sources
 * setting does not favour.
 */
export const READ_KNOWLEDGE = { rerank: true, perDocument: 4, dedupe: true, reserve: 2 } as const satisfies SearchOptions;

/** Passages a writer reads. They are short (see chunk.ts), and the off-topic ones are not sent, so often fewer. */
export const READ_K = 12;

/** Candidates read for the reranker: it reads each one against the question (about 0.2 s for this many). */
export const RERANK_POOL = 80;

export type SearchOptions = Omit<SelectOptions, "k" | "floor" | "biasScale"> & {
  /**
   * Has the reranker read the candidates against the query: they are ordered by its relevance, which
   * becomes their `score`, and the off-topic ones are dropped, so fewer than k may come back. When the
   * reranker fails or is slow, the search goes on with the similarity order.
   */
  rerank?: boolean;
  /**
   * The question the reranker judges passages against, when it is better put than `query` (the chat's
   * rewritten question). A promise is awaited only once the candidates are read, so it costs no time
   * while the search runs; null or a rejection means `query`.
   */
  rerankQuery?: string | null | Promise<string | null>;
};

/**
 * Top-k ready, non-excluded passages of a site by cosine similarity; chunks of one source collapse to the best
 * (to the best `perDocument` for the owner's documents and notes).
 * With a source weight other than 0 a bigger pool is read, so the favoured side can move up from below the cut.
 */
export async function searchKnowledge(
  siteId: string,
  query: string,
  k = 6,
  executor: Executor = db,
  opts: SearchOptions = {},
): Promise<KnowledgeHit[]> {
  const weight = opts.weight ?? 0;
  const pool = opts.rerank ? RERANK_POOL : weight === 0 ? k * 4 : k * 8;
  // Settled into a value now: a rewrite that fails while the candidates are read must not go unhandled.
  const rerankQuery = Promise.resolve(opts.rerankQuery).catch(() => null);
  const [qv] = await getEmbedder().embed([query], "query");
  const distance = cosineDistance(kbChunks.embedding, qv);
  const rows = await executor.transaction(async (tx) => {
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
    return tx
      .select({
        sourceId: kbSources.id,
        kind: kbSources.kind,
        title: kbSources.title,
        caption: kbSources.caption,
        url: kbSources.url,
        language: kbSources.language,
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
  });
  let candidates: Candidate[] = rows;
  let floor: number | undefined;
  let biasScale: number | undefined;
  if (opts.rerank && rows.length > 0) {
    try {
      const question = (await rerankQuery) || query;
      const scores = await getReranker().rerank(question, rows.map((r) => r.content));
      candidates = rows.map((r, i) => ({ ...r, score: scores[i] }));
      floor = RERANK_FLOOR;
      biasScale = RERANK_BIAS_SCALE;
    } catch (err) {
      console.error("knowledge rerank failed; using the similarity order", { siteId }, err);
    }
  }
  return selectPassages(candidates, { ...opts, k, weight, floor, biasScale }).map((r) => {
    const hit: KnowledgeHit & { language?: unknown } = { ...r };
    delete hit.language;
    return hit;
  });
}
