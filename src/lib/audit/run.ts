// An answer audit run: every active test case asked through the real visitor answer path with the levers
// as they were when the run was started, each answer graded by the reviewer, and the results saved. The
// cost goes to usage_events only (kind "audit"), never to the visitor bot's or the owner's monthly budget.
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, auditResults, auditRuns, sites, type Account, type Site } from "@/db/schema";
import type { TokenUsage } from "@/lib/ai/pricing";
import { answerAsVisitor, snapshotLevers, type VisitorReply } from "@/lib/chat/answer-as-visitor";
import { ModelEmptyReplyError } from "@/lib/chat/model";
import { NotFoundError } from "@/lib/errors";
import { enqueue, JOBS } from "@/lib/jobs";
import { productCatalogue } from "@/lib/kb/catalogue";
import { aiBlocked, getQuota, recordAuditUsage } from "@/lib/usage/meter";
import { hit } from "@/lib/usage/rate-limit";
import { listCases, type AuditCase } from "./cases";
import { auditBlocked, AUDIT_ERRORS } from "./gate";
import { defaultCallJson, type CallJson } from "./model";
import { parseReview, REVIEW_JSON_SCHEMA, reviewInput, reviewSystem, type Review } from "./review";
import type { AuditTurn, LeverSnapshot } from "./types";

export const RUNS_PER_DAY = 10;
export const RUNS_KEPT = 20;
const CONCURRENCY = 3;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const RUN_ERRORS = {
  noCases: "Add at least one question first.",
  rate: `You can run ${RUNS_PER_DAY} audits a day. Try again tomorrow.`,
  inProgress: "A run is already in progress.",
} as const;

export type AuditRun = typeof auditRuns.$inferSelect;
export type AuditResult = typeof auditResults.$inferSelect;
/** A run with its results. The run's `settings` are the levers every one of its results was answered with. */
export type AuditRunView = AuditRun & { results: AuditResult[] };

export async function siteWithAccount(siteId: string): Promise<{ site: Site; account: Account }> {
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

  const started = await db.transaction(async (tx) => {
    // Lock the site row so two starts at once can't both find no run in progress.
    await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId)).for("update");
    const [busy] = await tx
      .select({ id: auditRuns.id })
      .from(auditRuns)
      .where(
        and(
          eq(auditRuns.siteId, siteId),
          inArray(auditRuns.status, ["queued", "running"]),
          freshSince(new Date(now.getTime() - RUN_STALE_SECONDS * 1000)),
        ),
      )
      .limit(1);
    if (busy) return { error: RUN_ERRORS.inProgress };
    if (!(await hit(`audit:site:${siteId}`, RUNS_PER_DAY, 86_400, now))) return { error: RUN_ERRORS.rate };
    const [inserted] = await tx
      .insert(auditRuns)
      .values({ siteId, startedBy: userId, status: "queued", settings: snapshotLevers(site), total: cases.length, createdAt: now })
      .returning({ id: auditRuns.id });
    return inserted;
  });
  if ("error" in started) return started;
  const run = started;
  // Keep the newest runs only; their results go with them (on delete cascade).
  const kept = db
    .select({ id: auditRuns.id })
    .from(auditRuns)
    .where(eq(auditRuns.siteId, siteId))
    .orderBy(desc(auditRuns.createdAt), desc(auditRuns.id))
    .limit(RUNS_KEPT);
  await db.delete(auditRuns).where(and(eq(auditRuns.siteId, siteId), notInArray(auditRuns.id, kept)));
  try {
    await enqueue(JOBS.auditRun, { runId: run.id });
  } catch (err) {
    await db.update(auditRuns).set({ status: "failed", finishedAt: new Date() }).where(eq(auditRuns.id, run.id));
    throw err;
  }
  return { runId: run.id };
}

/** What one question was answered with: the levers (every one of them) and what the reviewer holds it to. */
export type AnswerAndReviewInput = {
  history: AuditTurn[];
  question: string;
  pageId: string | null;
  expectation: string;
  overrides: LeverSnapshot & { extraPassages?: { title: string; content: string }[] };
};

export type AnswerAndReview = {
  /** Null when no answer was given (the model failed). */
  reply: VisitorReply | null;
  /** Null when there is no answer, or the reviewer failed or replied in a shape that can't be read. */
  review: Review | null;
  verdict: "good" | "problem" | "error";
  /** Every model call is metered (kind "audit"); this is their total. */
  costMicros: number;
  error?: "answer" | "review";
};

/**
 * Asks one question through the visitor answer path with the given levers and has the reviewer grade the
 * answer. Shared by audit runs, fix previews and single re-runs. A failure is returned as an error verdict,
 * never thrown, and what it cost is still metered.
 */
export async function answerAndReview(
  site: Site,
  input: AnswerAndReviewInput,
  opts: { callModel?: CallJson; catalogue?: string | null; logContext?: Record<string, unknown> } = {},
): Promise<AnswerAndReview> {
  const callModel = opts.callModel ?? defaultCallJson;
  const log = opts.logContext ?? {};
  let cost = 0;
  const meter = async (model: string, usage: TokenUsage) => {
    cost += await recordAuditUsage({ accountId: site.accountId, siteId: site.id, model, usage });
  };
  const failed = (error: "answer" | "review", reply: VisitorReply | null = null): AnswerAndReview => ({
    reply,
    review: null,
    verdict: "error",
    costMicros: cost,
    error,
  });

  let answered;
  try {
    answered = await answerAsVisitor(site, {
      message: input.question,
      history: input.history,
      pageId: input.pageId,
      overrides: input.overrides,
      missingPage: "home",
    });
  } catch (err) {
    console.error("audit answer failed", log, err);
    // A reply that spent the output limit before writing anything still cost its tokens.
    if (err instanceof ModelEmptyReplyError) await meter(err.model, err.usage);
    return failed("answer");
  }
  if ("error" in answered) {
    console.error("audit answer failed: no page to answer on", log);
    return failed("answer");
  }
  const { reply } = answered;
  await meter(reply.model, answered.usage);
  if (answered.searchUsage) await meter(answered.searchUsage.model, answered.searchUsage.usage);

  const levers: LeverSnapshot = {
    answerStyle: input.overrides.answerStyle,
    personality: input.overrides.personality,
    personalityNotes: input.overrides.personalityNotes,
    guardrails: input.overrides.guardrails,
    chatModel: input.overrides.chatModel,
    sourceWeight: input.overrides.sourceWeight,
  };
  let reviewed;
  try {
    const catalogue = opts.catalogue !== undefined ? opts.catalogue : await productCatalogue(site.id, site.defaultLanguage);
    reviewed = await callModel(
      reviewSystem(),
      reviewInput({
        history: input.history,
        question: input.question,
        answer: reply.answer,
        page: reply.page.passage,
        sources: reply.sources,
        catalogue,
        levers,
        expectation: input.expectation,
        siteName: site.name,
      }),
      REVIEW_JSON_SCHEMA,
    );
  } catch (err) {
    console.error("audit review failed", log, err);
    return failed("review", reply);
  }
  await meter(reviewed.model, reviewed.usage);
  const review = reviewed.content === null ? null : parseReview(reviewed.content);
  if (!review) return failed("review", reply);
  return { reply, review, verdict: review.verdict, costMicros: cost };
}

type CaseOutcome = Omit<typeof auditResults.$inferInsert, "runId" | "costMicros">;

/**
 * Asks one case with the run's levers, reviews the answer and saves the result. False when the run is no
 * longer running (failed as stale meanwhile), so no more cases are asked for it.
 */
async function runCase(run: AuditRun, site: Site, item: AuditCase, catalogue: string | null, callModel: CallJson): Promise<boolean> {
  const out = await answerAndReview(
    site,
    { history: item.history, question: item.question, pageId: item.pageSourceId, expectation: item.expectation, overrides: run.settings },
    { callModel, catalogue, logContext: { runId: run.id, caseId: item.id } },
  );
  const { reply, review } = out;
  const outcome: CaseOutcome = {
    caseId: item.id,
    history: item.history,
    question: item.question,
    ...(reply
      ? { answer: reply.answer, followUps: reply.followUps, images: reply.images, sources: reply.sources, page: reply.page }
      : {}),
    verdict: out.verdict,
    ...(review ? { findings: review.findings, likelyCause: review.likelyCause } : {}),
  };
  const cost = out.costMicros;
  await db.insert(auditResults).values({ ...outcome, runId: run.id, costMicros: cost });
  // Cases finish side by side, so the counters are bumped in SQL rather than read and written back.
  const [after] = await db
    .update(auditRuns)
    .set({
      good: sql`${auditRuns.good} + ${outcome.verdict === "good" ? 1 : 0}`,
      problems: sql`${auditRuns.problems} + ${outcome.verdict === "problem" ? 1 : 0}`,
      errors: sql`${auditRuns.errors} + ${outcome.verdict === "error" ? 1 : 0}`,
      costMicros: sql`${auditRuns.costMicros} + ${cost}`,
    })
    .where(eq(auditRuns.id, run.id))
    .returning({ status: auditRuns.status });
  return after?.status === "running";
}

/**
 * The audit-run job. A case that fails is saved as an error and the run goes on; anything else fails the run.
 * An account blocked since the run was queued makes no model calls: the run fails.
 */
export async function runAudit(runId: string, opts: { callModel?: CallJson; concurrency?: number } = {}): Promise<void> {
  // Claim the run, so a second delivery of the job (or a pruned run) does nothing.
  const [run] = await db
    .update(auditRuns)
    .set({ status: "running", startedAt: new Date() })
    .where(and(eq(auditRuns.id, runId), eq(auditRuns.status, "queued")))
    .returning();
  if (!run) return;
  const callModel = opts.callModel ?? defaultCallJson;
  // Only a run still running is finished: one failed as stale meanwhile stays failed.
  const finish = (status: "done" | "failed") =>
    db
      .update(auditRuns)
      .set({ status, finishedAt: new Date() })
      .where(and(eq(auditRuns.id, runId), eq(auditRuns.status, "running")));
  let cases: AuditCase[];
  let site: Site;
  let account: Account;
  let catalogue: string | null;
  try {
    ({ site, account } = await siteWithAccount(run.siteId));
    if (auditBlocked(account)) {
      await finish("failed");
      return;
    }
    cases = await listCases(run.siteId);
    // The cases may have changed since the run was queued; the total is what is actually asked.
    await db.update(auditRuns).set({ total: cases.length }).where(eq(auditRuns.id, runId));
    catalogue = await productCatalogue(site.id, site.defaultLanguage);
  } catch (err) {
    await finish("failed");
    throw err;
  }

  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < cases.length) {
      const item = cases[next++];
      if (!(await runCase(run, site, item, catalogue, callModel))) stopped = true;
    }
  };
  // Every worker settles before the run's status is set, so none writes to a run already marked failed.
  const settled = await Promise.allSettled(Array.from({ length: Math.max(1, opts.concurrency ?? CONCURRENCY) }, worker));
  const failure = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
  await finish(failure ? "failed" : "done");
  if (failure) throw failure.reason;
}

/**
 * A run still queued or running this long after its job claimed it (or, never claimed, after it was
 * created) has outlived its job (the queue's expiry).
 */
export const RUN_STALE_SECONDS = 1800;

/** Runs that have outlived their job, by the time they started (or were created, if never started). */
function staleSince(cutoff: Date) {
  return or(
    and(isNotNull(auditRuns.startedAt), lt(auditRuns.startedAt, cutoff)),
    and(isNull(auditRuns.startedAt), lt(auditRuns.createdAt, cutoff)),
  );
}

/** Runs still within their job's time, by the same measure. */
function freshSince(cutoff: Date) {
  return or(
    and(isNotNull(auditRuns.startedAt), gte(auditRuns.startedAt, cutoff)),
    and(isNull(auditRuns.startedAt), gte(auditRuns.createdAt, cutoff)),
  );
}

/** The site's newest run (any status) and the newest finished run before it, each with its results. */
export async function latestRuns(
  siteId: string,
  opts: { now?: Date } = {},
): Promise<{ current: AuditRunView | null; previous: AuditRunView | null }> {
  const now = opts.now ?? new Date();
  // A run whose job expired or died would otherwise be polled forever.
  await db
    .update(auditRuns)
    .set({ status: "failed", finishedAt: now })
    .where(
      and(
        eq(auditRuns.siteId, siteId),
        inArray(auditRuns.status, ["queued", "running"]),
        staleSince(new Date(now.getTime() - RUN_STALE_SECONDS * 1000)),
      ),
    );
  const [newest] = await db
    .select()
    .from(auditRuns)
    .where(eq(auditRuns.siteId, siteId))
    .orderBy(desc(auditRuns.createdAt), desc(auditRuns.id))
    .limit(1);
  const [previousDone] = newest
    ? await db
        .select()
        .from(auditRuns)
        .where(and(eq(auditRuns.siteId, siteId), eq(auditRuns.status, "done"), lt(auditRuns.createdAt, newest.createdAt)))
        .orderBy(desc(auditRuns.createdAt), desc(auditRuns.id))
        .limit(1)
    : [];
  const runs = previousDone ? [newest, previousDone] : newest ? [newest] : [];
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
 * Fixed: a case that was a problem in the previous run and is good now. New problems: a case that is a
 * problem now and was not one before (good, an error, or not asked then). Matched by case.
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
    if (was !== "problem" && now === "problem") newProblems++;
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
