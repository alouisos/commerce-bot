import { redirect } from "next/navigation";
import { inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { kbSources } from "@/db/schema";
import { Poller } from "@/components/Poller";
import { listCases, MAX_ACTIVE_CASES } from "@/lib/audit/cases";
import { listChanges } from "@/lib/audit/fix";
import { auditBlocked, AUDIT_ERRORS } from "@/lib/audit/gate";
import { compareRuns, effectiveVerdict, latestRuns, liveBotBlocked, siteWithAccount, type AuditRunView } from "@/lib/audit/run";
import { snapshotLevers } from "@/lib/chat/answer-as-visitor";
import { testChatPages } from "@/lib/chat/test-chat";
import { LIMITS } from "@/shared/widget-protocol";
import { loadSite } from "../load-site";
import { LeversPanel, type ChangeView } from "./levers-panel";
import { RunResults, type RunView } from "./run-results";
import { TestSet } from "./test-set";

// Design (impeccable, Operate mode, within DESIGN.md's Night-Market Sign Stack):
// - The owner visits for two minutes, so the latest audit comes first and its problems lead; good answers
//   and errors stay folded away. The levers sit in a side column on wide screens (below on narrow ones),
//   so "What shaped this answer" can link straight to the setting that shaped it.
// - One primary (sodium) action per work area: Run audit in the results' header strip, Save in the levers,
//   Suggest questions only while the test set is empty (it is then the page's one way forward).
// - Quiet by default: amber notices only for a blocked account or a paused live bot; a problem is an amber
//   badge, never red neon (that stays the lit sign and real critical state).

const fmt = (d: Date) =>
  d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

function runView(run: AuditRunView | null, previous: AuditRunView | null): RunView | null {
  if (!run) return null;
  const before = new Map(previous?.results.flatMap((r) => (r.caseId ? [[r.caseId, effectiveVerdict(r)] as const] : [])) ?? []);
  const results = run.results.map((r) => ({
    id: r.id,
    history: r.history,
    question: r.question,
    answer: r.answer,
    followUps: r.followUps,
    images: r.images,
    sources: r.sources,
    page: r.page ?? undefined,
    verdict: effectiveVerdict(r),
    reviewerVerdict: r.verdict,
    ownerVerdict: r.ownerVerdict,
    findings: r.findings,
    likelyCause: r.likelyCause,
    // New problems are listed first: a problem now that was not one in the previous finished run.
    isNew: previous !== null && effectiveVerdict(r) === "problem" && (!r.caseId || before.get(r.caseId) !== "problem"),
  }));
  const count = (v: string) => results.filter((r) => r.verdict === v).length;
  return {
    id: run.id,
    status: run.status,
    total: run.total,
    good: count("good"),
    problems: count("problem"),
    errors: count("error"),
    when: fmt(run.finishedAt ?? run.createdAt),
    settings: run.settings,
    results,
    comparison: run.status === "done" && previous ? compareRuns(run, previous) : null,
  };
}

export default async function AuditPage({ params }: PageProps<"/app/sites/[siteId]/audit">) {
  const { siteId } = await params;
  // requireUser + requireSiteAccess (404 otherwise), checked here and not only in the layout.
  const site = await loadSite(siteId);
  if (site.purpose === "booking") redirect(`/app/sites/${site.id}/bookings`);
  const [{ account }, cases, runs, paused, changes, pages] = await Promise.all([
    siteWithAccount(site.id),
    listCases(site.id),
    latestRuns(site.id),
    liveBotBlocked(site.id),
    listChanges(site.id),
    testChatPages(site.id),
  ]);
  const blocked = auditBlocked(account);
  const current = runView(runs.current, runs.previous);
  const inProgress = current?.status === "queued" || current?.status === "running";
  const levers = snapshotLevers(site);

  // A fact's change names the fact by its knowledge title, while it still exists.
  const factIds = changes.flatMap((c) => (c.lever === "knowledge" && c.after && typeof c.after === "object" ? [c.after.sourceId] : []));
  const facts =
    factIds.length > 0
      ? new Map(
          (await db.select({ id: kbSources.id, title: kbSources.title }).from(kbSources).where(inArray(kbSources.id, factIds))).map(
            (s) => [s.id, s.title],
          ),
        )
      : new Map<string, string>();
  const changeViews: ChangeView[] = changes.map((c) => ({
    id: c.id,
    lever: c.lever,
    before: typeof c.before === "string" ? c.before : null,
    after: typeof c.after === "string" ? c.after : null,
    factTitle: c.after && typeof c.after === "object" ? (facts.get(c.after.sourceId) ?? null) : null,
    fromFix: c.resultId !== null,
    when: fmt(c.createdAt),
    undone: c.undoneAt !== null,
  }));
  const problemIds = current?.results.filter((r) => r.verdict === "problem").map((r) => r.id) ?? [];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-2xl">Audit</h2>
        <p className="max-w-[72ch] text-sm text-ink-muted">
          Ask {site.botName} the questions you save here, exactly as a visitor would, and let an AI reviewer flag answers
          that are wrong, pushy or miss the point. Each answer shows the settings that shaped it, so you can change them
          and check again. Audits don&apos;t count towards your AI budget.
        </p>
      </div>
      {blocked && (
        <p role="status" className="notice notice-warn text-sm">
          <span className="lamp lamp-warn" aria-hidden="true" />
          <span>{AUDIT_ERRORS.blocked}</span>
        </p>
      )}
      {paused && (
        <p role="status" className="notice notice-warn text-sm">
          <span className="lamp lamp-warn" aria-hidden="true" />
          <span>Your live bot is paused this month, so visitors currently get your fallback message, not these answers.</span>
        </p>
      )}
      <Poller active={inProgress} />
      <div className="audit-layout">
        <div className="flex min-w-0 flex-col gap-6">
          <RunResults
            siteId={site.id}
            botName={site.botName}
            run={current}
            hasCases={cases.length > 0}
            blocked={blocked}
            levers={levers}
          />
          <TestSet
            siteId={site.id}
            cases={cases.map((c) => ({
              id: c.id,
              history: c.history,
              question: c.question,
              expectation: c.expectation,
              origin: c.origin,
              pageSourceId: c.pageSourceId,
            }))}
            pages={pages}
            maxCases={MAX_ACTIVE_CASES}
            messageMax={LIMITS.messageMaxChars}
            blocked={blocked}
            defaultLanguage={site.defaultLanguage}
          />
        </div>
        <LeversPanel
          siteId={site.id}
          levers={levers}
          changes={changeViews}
          problemIds={inProgress ? [] : problemIds}
          canRerun={!blocked && cases.length > 0 && !inProgress}
          knowledgeHref={`/app/sites/${site.id}/knowledge`}
          runKey={current ? `${current.id}:${current.status}` : "none"}
        />
      </div>
    </div>
  );
}
