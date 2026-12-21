// Measures knowledge retrieval for one site against real visitor questions. Read-only on the database.
//
//   tsx --tsconfig tsconfig.json scripts/eval-retrieval.mts <siteId> <dataDir> [cases=60]
//
// <dataDir> holds what the run needs between runs and is NOT part of the repo: the sampled questions are
// visitors' own words. cases.json is sampled on the first run; judgments, re-chunk embeddings, rerank
// scores and rewritten queries are cached there, so a second run only pays for what is new.
//
// Every passage a variant would send is graded 0-3 by a model. For every variant it prints, over all
// cases: the share of cases with at least one passage graded 3 ("answer") and 2+ ("useful"), the passages
// graded 2+ per reply ("good"), the share of sent passages graded 0 ("junk"), and what a reply is sent.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

if (existsSync("/etc/concierge.env")) process.loadEnvFile("/etc/concierge.env");
const [siteId, dataDir, casesArg] = process.argv.slice(2);
if (!siteId || !dataDir) throw new Error("usage: eval-retrieval.mts <siteId> <dataDir> [cases]");
mkdirSync(dataDir, { recursive: true });

const { db } = await import("@/db/client");
const { sql } = await import("drizzle-orm");
const { getAnthropic } = await import("@/lib/ai/anthropic");
const { getEmbedder } = await import("@/lib/ai/embed");
const { fakeReranker, voyageReranker } = await import("@/lib/ai/rerank");
const { searchQuery } = await import("@/lib/chat/answer");
const { REWRITE_MODEL, REWRITE_SYSTEM, rewriteInput } = await import("@/lib/chat/rewrite");
const { CHUNK_MAX_CHARS, chunkText } = await import("@/lib/kb/chunk");
const { selectPassages, READ_K, READ_KNOWLEDGE, RERANK_BIAS_SCALE, RERANK_FLOOR, RERANK_POOL } = await import("@/lib/kb/search");

const JUDGE_MODEL = "claude-haiku-5-5";
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 24);
function cache<T>(name: string): { data: Record<string, T>; save(): void } {
  const path = `${dataDir}/${name}.json`;
  const data = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, T>) : {};
  return { data, save: () => writeFileSync(path, JSON.stringify(data)) };
}
async function pooled<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) {
      const at = i++;
      await fn(items[at], at);
    }
  }));
}

// ---- the site's knowledge -------------------------------------------------------------------------
type Chunk = { id: string; sourceId: string; kind: "document" | "image" | "text" | "page"; title: string; url: string | null; language: string | null; ordinal: number; content: string; v: number[] };
const [site] = (await db.execute(sql`select source_weight from sites where id = ${siteId}`)) as unknown as { source_weight: number }[];
if (!site) throw new Error("site not found");
const rows = (await db.execute(sql`
  select c.id, c.source_id, s.kind, s.title, s.url, c.ordinal, c.content, c.embedding::text as embedding
  from kb_chunks c join kb_sources s on s.id = c.source_id
  where c.site_id = ${siteId} and s.status = 'ready' and not s.excluded order by c.source_id, c.ordinal`)) as unknown as Record<string, string>[];
/** A page's language, as the crawl will store it; here guessed from its text (Greek letters or not). */
const guessLanguage = (text: string) => ((text.match(/[\u0370-\u03ff]/g)?.length ?? 0) > text.length * 0.2 ? "el" : "en");
const original: Chunk[] = rows.map((r) => ({
  id: r.id, sourceId: r.source_id, kind: r.kind as Chunk["kind"], title: r.title, url: r.url, ordinal: Number(r.ordinal), content: r.content,
  language: r.kind === "page" ? guessLanguage(r.content) : null,
  v: JSON.parse(r.embedding) as number[],
}));
console.log(`${original.length} chunks of ${new Set(original.map((c) => c.sourceId)).size} sources`);

// ---- smaller chunks, rebuilt from the stored ones ---------------------------------------------------
const PAGE_HEADER = /^Page: .*\nURL: .*\n(?:Product: .*\n)?/;
function sourceTexts(): { first: Chunk; header: string; text: string }[] {
  const by = new Map<string, Chunk[]>();
  for (const c of original) by.set(c.sourceId, [...(by.get(c.sourceId) ?? []), c]);
  return [...by.values()].map((cs) => {
    const header = cs[0].kind === "page" ? (PAGE_HEADER.exec(cs[0].content)?.[0] ?? "") : "";
    let text = "";
    for (const c of cs) {
      const body = c.content.slice(c.kind === "page" ? (PAGE_HEADER.exec(c.content)?.[0].length ?? 0) : 0);
      let overlap = 0;
      for (let n = Math.min(400, body.length, text.length); n > 20; n--) {
        if (text.endsWith(body.slice(0, n))) { overlap = n; break; }
      }
      text += (text && !overlap ? "\n\n" : "") + body.slice(overlap);
    }
    return { first: cs[0], header, text };
  });
}
const embedCache = cache<number[]>("embeddings");
async function rechunk(maxChars: number, label: boolean): Promise<Chunk[]> {
  const out: Chunk[] = [];
  for (const s of sourceTexts()) {
    if (s.first.kind === "image") { out.push(s.first); continue; }
    const head = s.header || (label ? `From: ${s.first.title}\n` : "");
    chunkText(s.text, { maxChars, overlapChars: Math.round(maxChars / 8) }).forEach((c, ordinal) =>
      out.push({ ...s.first, id: `${s.first.sourceId}:${maxChars}:${ordinal}`, ordinal, content: head + c, v: [] }));
  }
  const missing = out.filter((c) => c.v.length === 0 && !embedCache.data[sha(c.content)]);
  if (missing.length) {
    const vs = await getEmbedder().embed(missing.map((c) => c.content), "document");
    missing.forEach((c, i) => (embedCache.data[sha(c.content)] = vs[i]));
    embedCache.save();
  }
  for (const c of out) if (c.v.length === 0) c.v = embedCache.data[sha(c.content)];
  return out;
}

// ---- cases: real visitor messages with what came before them ----------------------------------------
type Turn = { role: "user" | "assistant"; content: string };
type Case = { id: string; message: string; history: Turn[]; pageTitle: string; pageLanguage: string | null };
const casesPath = `${dataDir}/cases.json`;
if (!existsSync(casesPath)) {
  const want = Number(casesArg ?? 60);
  const msgs = (await db.execute(sql`
    select m.id, m.conversation_id, m.role, m.content, c.first_page_url
    from messages m join conversations c on c.id = m.conversation_id
    where c.site_id = ${siteId} and not c.is_test and m.kind = 'chat' order by m.conversation_id, m.created_at, m.id`)) as unknown as Record<string, string>[];
  const all: Case[] = [];
  const byConv = new Map<string, Record<string, string>[]>();
  for (const m of msgs) byConv.set(m.conversation_id, [...(byConv.get(m.conversation_id) ?? []), m]);
  for (const conv of byConv.values()) {
    conv.forEach((m, i) => {
      if (m.role !== "visitor" || m.content.trim().length < 2) return;
      const history = conv.slice(Math.max(0, i - 8), i).map((h): Turn => ({ role: h.role === "visitor" ? "user" : "assistant", content: h.content }));
      const url = m.first_page_url ?? "";
      all.push({ id: m.id, message: m.content, history, pageTitle: "", pageLanguage: /\/en(\/|$)/.test(url) ? "en" : url ? "el" : null });
    });
  }
  // An even spread in a stable order, so the same site gives the same cases.
  all.sort((a, b) => sha(a.id).localeCompare(sha(b.id)));
  writeFileSync(casesPath, JSON.stringify(all.slice(0, want), null, 1));
}
const cases = JSON.parse(readFileSync(casesPath, "utf8")) as Case[];
console.log(`${cases.length} cases, ${cases.filter((c) => c.history.length).length} of them mid-conversation`);

// ---- queries ---------------------------------------------------------------------------------------
const rewriteCache = cache<string>("rewrites");
async function rewritten(c: Case): Promise<string> {
  if (c.history.length === 0) return c.message;
  // The same call the chat makes (src/lib/chat/rewrite.ts), without its time limit.
  const input = rewriteInput(c.message, c.history);
  const key = sha(JSON.stringify([REWRITE_SYSTEM, input]));
  if (!rewriteCache.data[key]) {
    const res = await getAnthropic().beta.messages.create({
      model: REWRITE_MODEL, max_tokens: 300, thinking: { type: "disabled" }, system: REWRITE_SYSTEM,
      messages: [{ role: "user", content: input }],
    });
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
    if (!text) throw new Error(`no rewritten query (stop: ${res.stop_reason})`);
    rewriteCache.data[key] = text;
  }
  return rewriteCache.data[key];
}
type QueryKind = "last" | "conversation" | "rewrite";
const queryText = async (c: Case, kind: QueryKind) =>
  kind === "last" ? c.message : kind === "conversation" ? searchQuery(c.message, c.history, c.pageTitle).trim() : await rewritten(c);
const queryVectors = cache<number[]>("query-vectors");
async function queryVector(q: string): Promise<number[]> {
  const key = sha(q);
  if (!queryVectors.data[key]) queryVectors.data[key] = (await getEmbedder().embed([q], "query"))[0];
  return queryVectors.data[key];
}

// ---- candidates -------------------------------------------------------------------------------------
const dot = (a: number[], b: number[]) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ς/g, "σ");
const tokens = (s: string) => norm(s).match(/[\p{L}\p{N}]{3,}/gu) ?? [];
function bm25(chunks: Chunk[]): (q: string, n: number) => Chunk[] {
  const docs = chunks.map((c) => tokens(c.content));
  const df = new Map<string, number>();
  for (const d of docs) for (const t of new Set(d)) df.set(t, (df.get(t) ?? 0) + 1);
  const avg = docs.reduce((s, d) => s + d.length, 0) / docs.length;
  return (q, n) => {
    const qt = [...new Set(tokens(q))];
    return docs
      .map((d, i) => {
        let s = 0;
        for (const t of qt) {
          const f = d.filter((x) => x === t).length;
          if (!f) continue;
          const idf = Math.log(1 + (docs.length - df.get(t)! + 0.5) / (df.get(t)! + 0.5));
          s += (idf * f * 2.2) / (f + 1.2 * (1 - 0.75 + (0.75 * d.length) / avg));
        }
        return { c: chunks[i], s };
      })
      .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, n).map((x) => x.c);
  };
}
const rerankCache = cache<number>("rerank");
const rerankTimes: { ms: number; passages: number; chars: number }[] = [];
async function rerankScores(q: string, cs: Chunk[]): Promise<number[]> {
  const keys = cs.map((c) => sha(`${q}\u0000${c.content}`));
  const missing = cs.map((c, i) => ({ c, i })).filter(({ i }) => rerankCache.data[keys[i]] === undefined);
  if (missing.length) {
    // A long timeout and patience with rate limits: this measures quality. The time each call took is
    // printed at the end, to judge whether a waiting visitor could afford it.
    const reranker = process.env.VOYAGE_API_KEY ? voyageReranker(process.env.VOYAGE_API_KEY, 60_000) : fakeReranker;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      try {
        const scores = await reranker.rerank(q, missing.map((m) => m.c.content));
        rerankTimes.push({ ms: Date.now() - started, passages: missing.length, chars: missing.reduce((s, m) => s + m.c.content.length, 0) });
        missing.forEach((m, j) => (rerankCache.data[keys[m.i]] = scores[j]));
        break;
      } catch (err) {
        if (attempt >= 10 || !/429/.test(String(err))) throw err;
        await new Promise((r) => setTimeout(r, 15_000));
      }
    }
  }
  return keys.map((k) => rerankCache.data[k]);
}

// ---- variants --------------------------------------------------------------------------------------
type Variant = {
  name: string; chunks: Chunk[]; query: QueryKind; pool: number; keyword?: number; rerank?: boolean; rerankQuery?: QueryKind;
  floor?: number; k: number; perDocument: number; reserve?: number; dedupe?: boolean; language?: boolean; weight?: number;
};
const scored: { variant: string; caseId: string; ch: Chunk; score: number }[] = [];
async function run(v: Variant, c: Case): Promise<Chunk[]> {
  const q = await queryText(c, v.query);
  const qv = await queryVector(q);
  let cand = v.chunks.map((ch) => ({ ch, score: dot(ch.v, qv) })).sort((a, b) => b.score - a.score).slice(0, v.pool);
  if (v.keyword) {
    const have = new Set(cand.map((x) => x.ch.id));
    for (const ch of lexical.get(v.chunks)!(q, v.keyword)) if (!have.has(ch.id)) cand.push({ ch, score: dot(ch.v, qv) });
  }
  if (v.rerank) {
    const scores = await rerankScores(await queryText(c, v.rerankQuery ?? v.query), cand.map((x) => x.ch));
    cand = cand.map((x, i) => ({ ch: x.ch, score: scores[i] }));
  }
  const picked = selectPassages(
    cand.map((x) => ({ sourceId: x.ch.sourceId, kind: x.ch.kind, title: x.ch.title, caption: null, url: x.ch.url, content: x.ch.content, language: x.ch.language, score: x.score, ref: x.ch })),
    { k: v.k, weight: (v.weight ?? site.source_weight) as 0, perDocument: v.perDocument, reserve: v.reserve ?? 0, dedupe: v.dedupe ?? false, floor: v.rerank ? v.floor : undefined, biasScale: v.rerank ? RERANK_BIAS_SCALE : 1, language: v.language ? c.pageLanguage : null },
  );
  if (v.rerank && v.floor === undefined) for (const p of picked) scored.push({ variant: v.name, caseId: c.id, ch: (p as unknown as { ref: Chunk }).ref, score: p.score });
  return picked.map((p) => (p as unknown as { ref: Chunk }).ref);
}

const small = await rechunk(CHUNK_MAX_CHARS, true);
const lexical = new Map([original, small].map((cs) => [cs, bm25(cs)]));
// What the chat does (src/lib/chat/answer.ts, READ_KNOWLEDGE), then the same with one part taken away.
const shipped = {
  chunks: small, query: "conversation" as const, rerankQuery: "rewrite" as const, pool: RERANK_POOL, rerank: true, floor: RERANK_FLOOR,
  k: READ_K, perDocument: READ_KNOWLEDGE.perDocument, reserve: READ_KNOWLEDGE.reserve, dedupe: READ_KNOWLEDGE.dedupe, language: true,
};
const variants: Variant[] = [
  { name: "start: last message, big chunks, 6 passages", chunks: original, query: "last", pool: 48, k: 6, perDocument: 1 },
  { name: "conversation query, big chunks, 8 passages", chunks: original, query: "conversation", pool: 32, k: 8, perDocument: 2 },
  { name: "the chat now", ...shipped },
  { name: "  without the rewritten question", ...shipped, rerankQuery: undefined },
  { name: "  without the reranker", ...shipped, rerank: false, rerankQuery: undefined, floor: undefined },
  { name: "  without the floor", ...shipped, floor: undefined },
  { name: "  with big chunks, 8 passages", ...shipped, chunks: original, pool: 40, k: 8, perDocument: 2 },
  { name: "  without reserve, dedupe, language", ...shipped, reserve: 0, dedupe: false, language: false },
  { name: "  with keyword candidates added", ...shipped, keyword: 20 },
];

const results = new Map<string, Chunk[][]>();
for (const v of variants) {
  const out: Chunk[][] = new Array(cases.length);
  await pooled(cases, 2, async (c, i) => { out[i] = await run(v, c); });
  results.set(v.name, out);
  rerankCache.save(); rewriteCache.save(); queryVectors.save();
}

// ---- judgments -------------------------------------------------------------------------------------
const grades = cache<number>("grades");
const gradeKey = (c: Case, ch: Chunk) => sha(`${c.id}\u0000${ch.content}`);
let judgeFailures = 0;
const todo: { c: Case; chunks: Chunk[] }[] = [];
cases.forEach((c, i) => {
  const need = new Map<string, Chunk>();
  for (const out of results.values()) for (const ch of out[i]) if (grades.data[gradeKey(c, ch)] === undefined) need.set(gradeKey(c, ch), ch);
  const list = [...need.values()];
  for (let j = 0; j < list.length; j += 6) todo.push({ c, chunks: list.slice(j, j + 6) });
});
console.log(`judging ${todo.reduce((s, t) => s + t.chunks.length, 0)} new passages`);
await pooled(todo.slice(0, Number(process.env.JUDGE_LIMIT ?? 1e9)), 6, async ({ c, chunks }) => {
  const convo = c.history.slice(-6).map((t) => `${t.role === "user" ? "Visitor" : "Assistant"}: ${t.content.slice(0, 700)}`).join("\n");
  const res = await getAnthropic().beta.messages.create({
    model: JUDGE_MODEL, max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object", properties: { grades: { type: "array", items: { type: "integer" } } }, required: ["grades"], additionalProperties: false } } },
    system: 'You grade passages from a shop\'s knowledge base for a shop assistant that must answer a visitor. For each passage, grade how much it helps to answer the visitor\'s NEW message (read in the light of the chat so far): 3 = contains the information the answer needs; 2 = useful supporting information for this answer; 1 = same broad topic but not needed; 0 = unrelated or boilerplate. Return "grades": one integer per passage, in order.',
    messages: [{ role: "user", content: `${convo ? `Chat so far:\n${convo}\n\n` : ""}NEW message from the visitor:\n${c.message}\n\n${chunks.map((ch, i) => `<passage ${i + 1}>\n${ch.content}\n</passage ${i + 1}>`).join("\n\n")}` }],
  });
  const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  let arr: number[] = [];
  try {
    arr = (JSON.parse(text) as { grades: number[] }).grades;
  } catch {
    // counted below
  }
  if (arr.length !== chunks.length) {
    if (judgeFailures++ < 2) console.error(`judge output not understood (stop: ${res.stop_reason}): ${JSON.stringify(text.slice(0, 300))} ${JSON.stringify(res.content.map((b) => b.type))}`);
    return;
  }
  chunks.forEach((ch, i) => (grades.data[gradeKey(c, ch)] = Math.max(0, Math.min(3, arr[i]))));
});
grades.save();
if (judgeFailures) console.log(`${judgeFailures} judge batches were not understood`);

// ---- report ----------------------------------------------------------------------------------------
const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(6);
console.log(`\n${"variant".padEnd(46)} answer useful  good   junk  sent  chars`);
for (const v of variants) {
  let answer = 0, useful = 0, good = 0, junk = 0, sent = 0, chars = 0;
  const n = cases.length;
  results.get(v.name)!.forEach((out, i) => {
    const g = out.map((ch) => grades.data[gradeKey(cases[i], ch)]).filter((x) => x !== undefined);
    answer += g.includes(3) ? 1 : 0;
    useful += g.some((x) => x >= 2) ? 1 : 0;
    good += g.filter((x) => x >= 2).length;
    junk += g.filter((x) => x === 0).length;
    sent += out.length;
    chars += out.reduce((s, ch) => s + ch.content.length, 0);
  });
  console.log(`${v.name.padEnd(46)} ${pct(answer / n)} ${pct(useful / n)} ${(good / n).toFixed(1).padStart(5)} ${pct(sent ? junk / sent : 0)} ${(sent / n).toFixed(1).padStart(5)} ${String(Math.round(chars / n)).padStart(6)}`);
}

// What the reranker's score means: the grades of passages by score, to choose the floor.
const caseById = new Map(cases.map((c) => [c.id, c]));
console.log("\nrerank score   passages  graded 0  graded 1  graded 2+");
for (const [lo, hi] of [[0, 0.1], [0.1, 0.2], [0.2, 0.3], [0.3, 0.4], [0.4, 0.5], [0.5, 0.6], [0.6, 0.8], [0.8, 1.01]]) {
  const g = scored.filter((x) => x.score >= lo && x.score < hi).map((x) => grades.data[gradeKey(caseById.get(x.caseId)!, x.ch)]).filter((x) => x !== undefined);
  if (g.length) console.log(`${lo.toFixed(1)}-${hi.toFixed(1)}`.padEnd(14), String(g.length).padStart(8), pct(g.filter((x) => x === 0).length / g.length).padStart(9), pct(g.filter((x) => x === 1).length / g.length).padStart(9), pct(g.filter((x) => x >= 2).length / g.length).padStart(10));
}
if (rerankTimes.length) {
  const full = rerankTimes.filter((t) => t.passages >= 20).map((t) => t.ms).sort((a, b) => a - b);
  if (full.length) console.log(`\nrerank calls of 20+ passages: ${full.length}, median ${full[Math.floor(full.length / 2)]} ms, 90th percentile ${full[Math.floor(full.length * 0.9)]} ms, ~${Math.round(rerankTimes.reduce((s, t) => s + t.chars, 0) / rerankTimes.length)} chars each`);
}
process.exit(0);
