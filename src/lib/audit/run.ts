// An answer audit run: every active test case asked through the real visitor answer path with the levers
// as they were when the run was started, each answer graded by the reviewer, and the results saved. The
// cost goes to usage_events only (kind "audit"), never to the visitor bot's or the owner's monthly budget.
import { and, asc, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, auditResults, auditRuns, sites, type Account, type Site } from "@/db/schema";
import type { TokenUsage } from "@/lib/ai/pricing";
import { answerAsVisitor, snapshotLevers } from "@/lib/chat/answer-as-visitor";
import { ModelEmptyReplyError } from "@/lib/chat/model";
import { NotFoundError } from "@/lib/errors";
import { enqueue, JOBS } from "@/lib/jobs";
import { productCatalogue } from "@/lib/kb/catalogue";
import { aiBlocked, getQuota, recordAuditUsage } from "@/lib/usage/meter";
import { hit } from "@/lib/usage/rate-limit";
import { listCases, type AuditCase } from "./cases";
import { auditBlocked, AUDIT_ERRORS } from "./gate";
import { defaultCallJson, type CallJson } from "./model";
import { parseReview, REVIEW_JSON_SCHEMA, reviewInput, reviewSystem } from "./review";

export const RUNS_PER_DAY = 10;
export const RUNS_KEPT = 20;
const CONCURRENCY = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const RUN_ERRORS = {
  noCases: "Add at least one question first.",
  rate: `You can run ${RUNS_PER_DAY} audits a day. Try again tomorrow.`,
} as const;

export type AuditRun = typeof auditRuns.$inferSelect;
export type AuditResult = typeof auditResults.$inferSelect;
/** A run with its results. The run's `settings` are the levers every one of its results was answered with. */
export type AuditRunView = AuditRun & { results: AuditResult[] };

async function siteWithAccount(siteId: string): Promise<{ site: Site; account: Account }> {
  const [row] = await db
    .select({ site: sites, account: accounts })
    .from(sites)
    .innerJoin(accounts, eq(accounts.id, sites.accountId))
    .where(eq(sites.id, siteId))
    .limit(1);
  if (!row) throw new NotFoundError("Site not found");
  return row;
}

/** Queues a run of every active case with the site's levers as they are now. */
export async function startAudit(
  siteId: string,
  userId: string,
  opts: { now?: Date } = {},
): Promise<{ runId: string } | { error: string }> {
  const now = opts.now ?? new Date();
  const { site, account } = await siteWithAccount(siteId);
  if (auditBlocked(account, now)) return { error: AUDIT_ERRORS.blocked };
  const cases = await listCases(siteId);
  if (cases.length === 0) return { error: RUN_ERRORS.noCases };
  if (!(await hit(`audit:site:${siteId}`, RUNS_PER_DAY, 86_400, now))) return { error: RUN_ERRORS.rate };

  const [run] = await db
    .insert(auditRuns)
    .values({ siteId, startedBy: userId, status: "queued", settings: snapshotLevers(site), total: cases.length, createdAt: now })
    .returning({ id: auditRuns.id });
  // Keep the newest runs only; their results go with them (on delete cascade).
  const kept = db
    .select({ id: auditRuns.id })
    .from(auditRuns)
    .where(eq(auditRuns.siteId, siteId))
    .orderBy(desc(auditRuns.createdAt), desc(auditRuns.id))
    .limit(RUNS_KEPT);
  await db.delete(auditRuns).where(and(eq(auditRuns.siteId, siteId), notInArray(auditRuns.id, kept)));
  await enqueue(JOBS.auditRun, { runId: run.id });
  return { runId: run.id };
}

type CaseOutcome = Omit<typeof auditResults.$inferInsert, "runId" | "costMicros">;

/** Asks one case and reviews the answer. Every model call is metered; the total is the case's cost. */
async function runCase(
  run: AuditRun,
  site: Site,
  accountId: string,
  item: AuditCase,
  catalogue: string | null,
  callModel: CallJson,
): Promise<void> {
  let cost = 0;
  const meter = async (model: string, usage: TokenUsage) => {
    cost += await recordAuditUsage({ accountId, siteId: site.id, model, usage });
  };
  const base = { caseId: item.id, history: item.history, question: item.question };
  const outcome = await (async (): Promise<CaseOutcome> => {
    let answered;
    try {
      answered = await answerAsVisitor(site, {
        message: item.question,
        history: item.history,
        pageId: item.pageSourceId,
        overrides: run.settings,
        missingPage: "home",
      });
    } catch (err) {
      console.error("audit answer failed", { runId: run.id, caseId: item.id }, err);
      // A reply that spent the output limit before writing anything still cost its tokens.
      if (err instanceof ModelEmptyReplyError) await meter(err.model, err.usage);
      return { ...base, verdict: "error" };
    }
    if ("error" in answered) return { ...base, verdict: "error" };
    const { reply } = answered;
    await meter(reply.model, answered.usage);
    if (answered.searchUsage) await meter(answered.searchUsage.model, answered.searchUsage.usage);
    const saved = { ...base, answer: reply.answer, followUps: reply.followUps, images: reply.images, sources: reply.sources, page: reply.page };

    let reviewed;
    try {
      reviewed = await callModel(
        reviewSystem(),
        reviewInput({
          history: item.history,
          question: item.question,
          answer: reply.answer,
          page: reply.page.passage,
          sources: reply.sources,
          catalogue,
          levers: run.settings,
          expectation: item.expectation,
          siteName: site.name,
        }),
        REVIEW_JSON_SCHEMA,
      );
    } catch (err) {
      console.error("audit review failed", { runId: run.id, caseId: item.id }, err);
      return { ...saved, verdict: "error" };
    }
    await meter(reviewed.model, reviewed.usage);
    const review = reviewed.content === null ? null : parseReview(reviewed.content);
    if (!review) return { ...saved, verdict: "error" };
    return { ...saved, verdict: review.verdict, findings: review.findings, likelyCause: review.likelyCause };
  })();

  await db.insert(auditResults).values({ ...outcome, runId: run.id, costMicros: cost });
  // Cases finish side by side, so the counters are bumped in SQL rather than read and written back.
  await db
    .update(auditRuns)
    .set({
      good: sql`${auditRuns.good} + ${outcome.verdict === "good" ? 1 : 0}`,
      problems: sql`${auditRuns.problems} + ${outcome.verdict === "problem" ? 1 : 0}`,
      errors: sql`${auditRuns.errors} + ${outcome.verdict === "error" ? 1 : 0}`,
      costMicros: sql`${auditRuns.costMicros} + ${cost}`,
    })
    .where(eq(auditRuns.id, run.id));
}

/** The audit-run job. A case that fails is saved as an error and the run goes on; anything else fails the run. */
export async function runAudit(runId: string, opts: { callModel?: CallJson; concurrency?: number } = {}): Promise<void> {
  const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId)).limit(1);
  // Gone (pruned) or already picked up: nothing to do.
  if (!run || run.status !== "queued") return;
  const callModel = opts.callModel ?? defaultCallJson;
  try {
    const { site, account } = await siteWithAccount(run.siteId);
    const cases = await listCases(run.siteId);
    // The cases may have changed since the run was queued; the total is what is actually asked.
    await db.update(auditRuns).set({ status: "running", total: cases.length }).where(eq(auditRuns.id, runId));
    const catalogue = await productCatalogue(site.id, site.defaultLanguage);

    let next = 0;
    const worker = async () => {
      while (next < cases.length) {
        const item = cases[next++];
        await runCase(run, site, account.id, item, catalogue, callModel);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? CONCURRENCY) }, worker));
    await db.update(auditRuns).set({ status: "done", finishedAt: new Date() }).where(eq(auditRuns.id, runId));
  } catch (err) {
    await db.update(auditRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(auditRuns.id, runId));
    throw err;
  }
}

/** The site's newest run and the one before it, each with its results. */
export async function latestRuns(siteId: string): Promise<{ current: AuditRunView | null; previous: AuditRunView | null }> {
  const runs = await db
    .select()
    .from(auditRuns)
    .where(eq(auditRuns.siteId, siteId))
    .orderBy(desc(auditRuns.createdAt), desc(auditRuns.id))
    .limit(2);
  const results =
    runs.length === 0
      ? []
      : await db
          .select()
          .from(auditResults)
          .where(inArray(auditResults.runId, runs.map((r) => r.id)))
          .orderBy(asc(auditResults.createdAt), asc(auditResults.id));
  const view = (run: AuditRun | undefined): AuditRunView | null =>
    run ? { ...run, results: results.filter((r) => r.runId === run.id) } : null;
  return { current: view(runs[0]), previous: view(runs[1]) };
}

/** The owner's verdict where they gave one, else the reviewer's. */
export function effectiveVerdict(r: Pick<AuditResult, "verdict" | "ownerVerdict">): AuditResult["verdict"] {
  return r.ownerVerdict ?? r.verdict;
}

/**
 * Cases asked in both runs whose answer went from a problem to good (fixed) or from good to a problem (new
 * problems). An error on either side counts as neither, and a case in only one run is not compared.
 */
export function compareRuns(current: AuditRunView, previous: AuditRunView | null): { fixed: number; newProblems: number } {
  if (!previous) return { fixed: 0, newProblems: 0 };
  const before = new Map(previous.results.flatMap((r) => (r.caseId ? [[r.caseId, effectiveVerdict(r)] as const] : [])));
  let fixed = 0;
  let newProblems = 0;
  for (const r of current.results) {
    const was = r.caseId ? before.get(r.caseId) : undefined;
    const now = effectiveVerdict(r);
    if (was === "problem" && now === "good") fixed++;
    if (was === "good" && now === "problem") newProblems++;
  }
  return { fixed, newProblems };
}

/** The owner overrides the reviewer's verdict on one result; null hands it back to the reviewer. */
export async function setOwnerVerdict(siteId: string, resultId: string, verdict: "good" | "problem" | null): Promise<void> {
  if (!UUID_RE.test(resultId)) throw new NotFoundError("Result not found");
  const ofSite = db.select({ id: auditRuns.id }).from(auditRuns).where(eq(auditRuns.siteId, siteId));
  const [row] = await db
    .update(auditResults)
    .set({ ownerVerdict: verdict })
    .where(and(eq(auditResults.id, resultId), inArray(auditResults.runId, ofSite)))
    .returning({ id: auditResults.id });
  if (!row) throw new NotFoundError("Result not found");
}

/** Whether the live bot is off this month (trial over, conversation ceiling or AI budget), for the page notice. */
export async function liveBotBlocked(siteId: string): Promise<boolean> {
  const { account } = await siteWithAccount(siteId);
  return aiBlocked(await getQuota(account));
}
