"use client";

import { useState, useTransition } from "react";
import { Markdown } from "@/components/Markdown";
import type { LeverSnapshot, AuditFinding, AuditTurn, LikelyCause } from "@/lib/audit/types";
import type { TestSource, TestReply } from "@/lib/chat/test-chat";
import { modelLabel } from "@/lib/ai/models";
import { PERSONALITY_PRESETS } from "@/lib/chat/personality";
import { ANSWER_STYLE_OPTIONS } from "@/lib/chat/style";
import type { WidgetImage } from "@/shared/widget-protocol";
import { ReplySources } from "../ask/test/test-chat";
import { causeAnchor } from "./client-logic";
import { FixDialog } from "./fix-dialog";
import { CAUSE_LABELS, FINDING_LABELS, plural } from "./labels";
import { setOwnerVerdictAction, startAuditAction } from "./run-actions";
import { useFocusLater } from "./use-focus-later";

// Design: the latest audit is one panel. Its header strip carries the page's primary action (Run audit); a
// ruled stat strip gives the counts in sodium numerals, with the comparison as a plain line beneath. Results
// are a ruled list inside the panel (no nested cards): problems open, new problems first; good answers and
// answers that couldn't be checked fold into two disclosures so a calm audit reads calm.

export type ResultView = {
  id: string;
  history: AuditTurn[];
  question: string;
  answer: string;
  followUps: string[];
  images: WidgetImage[];
  sources: TestSource[];
  page?: TestReply["page"];
  /** The owner's verdict where given, else the reviewer's. */
  verdict: "good" | "problem" | "error";
  reviewerVerdict: "good" | "problem" | "error";
  ownerVerdict: "good" | "problem" | null;
  findings: AuditFinding[];
  likelyCause: string | null;
  /** A problem now that was not one in the previous finished run. */
  isNew: boolean;
};

export type RunView = {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  total: number;
  good: number;
  problems: number;
  errors: number;
  /** When it finished, or was started while it hasn't. */
  when: string;
  settings: LeverSnapshot;
  results: ResultView[];
  /** Only for a finished run with a finished run before it. */
  comparison: { fixed: number; newProblems: number } | null;
};

type Props = {
  siteId: string;
  botName: string;
  run: RunView | null;
  hasCases: boolean;
  blocked: boolean;
  /** The levers as they are now. */
  levers: LeverSnapshot;
};

export function RunResults({ siteId, botName, run, hasCases, blocked, levers }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inProgress = run?.status === "queued" || run?.status === "running";
  const canRun = hasCases && !blocked && !inProgress;

  const runAudit = () =>
    start(async () => {
      setError(null);
      const out = await startAuditAction(siteId);
      if (out.error) setError(out.error);
    });

  const problems = run ? run.results.filter((r) => r.verdict === "problem").sort((a, b) => Number(b.isNew) - Number(a.isNew)) : [];
  const good = run ? run.results.filter((r) => r.verdict === "good") : [];
  const errors = run ? run.results.filter((r) => r.verdict === "error") : [];

  return (
    <section className="panel" aria-labelledby="audit-results-title">
      <header className="panel-head">
        <h3 id="audit-results-title">Latest audit</h3>
        {canRun && (
          <button type="button" className="btn-primary btn-sm" onClick={runAudit} disabled={pending} aria-busy={pending || undefined}>
            {pending ? "Starting…" : "Run audit"}
          </button>
        )}
      </header>
      <div className="panel-body flex flex-col gap-4">
        {error && (
          <p role="alert" className="settings-error">
            <span className="lamp lamp-crit" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        {!hasCases && !run && (
          <p className="max-w-[72ch] text-ink-muted">
            No saved questions yet. Start with a few questions your visitors ask: let {botName} suggest some from your
            products and pages, or add your own below. Then run an audit to see how each one is answered.
          </p>
        )}
        {hasCases && !run && (
          <p className="max-w-[72ch] text-ink-muted">
            Not run yet. An audit asks every saved question and takes a minute or two; you can leave this page meanwhile.
          </p>
        )}

        {run && inProgress && (
          <p role="status" className="flex items-center gap-3">
            <span className="lamp lamp-live" aria-hidden="true" />
            <span>
              {run.status === "queued" ? "Starting the audit…" : "Checking answers:"}{" "}
              <strong className="audit-num">
                {run.results.length} of {run.total}
              </strong>{" "}
              done. You can leave this page; the results are saved.
            </span>
          </p>
        )}
        {run?.status === "failed" && (
          <p role="status" className="notice text-sm">
            <span className="lamp" aria-hidden="true" />
            <span>
              The last audit stopped before it finished.{" "}
              {blocked ? "" : hasCases ? "Run it again when you're ready." : "Add a question to run it again."}
            </span>
          </p>
        )}

        {run?.status === "done" && (
          <>
            <dl className={run.errors > 0 ? "stat-strip grid-cols-3" : "stat-strip grid-cols-2"}>
              <div className="stat">
                <dt className="stat-label">Problems</dt>
                <dd className="stat-value">{run.problems}</dd>
                <dd className="stat-note">of {plural(run.total, "question")}</dd>
              </div>
              <div className="stat">
                <dt className="stat-label">Good answers</dt>
                <dd className="stat-value">{run.good}</dd>
                <dd className="stat-note">checked {run.when}</dd>
              </div>
              {run.errors > 0 && (
                <div className="stat">
                  <dt className="stat-label">Couldn&apos;t check</dt>
                  <dd className="stat-value">{run.errors}</dd>
                  <dd className="stat-note">asked again next run</dd>
                </div>
              )}
            </dl>
            {run.comparison && (
              <p className="text-sm text-ink-muted">
                {run.comparison.fixed} fixed, {plural(run.comparison.newProblems, "new problem")} since the last run.
              </p>
            )}
            {run.problems === 0 && <p className="text-ink-muted">No problems found. Every answer the reviewer read was fine.</p>}
          </>
        )}

        {problems.length > 0 && (
          <ol className="audit-list" aria-label="Problems">
            {problems.map((r, i) => (
              <li key={r.id}>
                <ResultItem
                  siteId={siteId}
                  botName={botName}
                  result={r}
                  run={run!}
                  levers={levers}
                  blocked={blocked}
                  showShaped={i === 0}
                />
              </li>
            ))}
          </ol>
        )}

        {good.length > 0 && (
          <details className="audit-fold">
            <summary>Good answers ({good.length})</summary>
            <ol className="audit-list">
              {good.map((r) => (
                <li key={r.id}>
                  <details className="audit-fold-item">
                    <summary>{r.question}</summary>
                    <ResultItem siteId={siteId} botName={botName} result={r} run={run!} levers={levers} blocked={blocked} />
                  </details>
                </li>
              ))}
            </ol>
          </details>
        )}

        {errors.length > 0 && (
          <details className="audit-fold">
            <summary>Couldn&apos;t check ({errors.length})</summary>
            <ul className="audit-list">
              {errors.map((r) => (
                <li key={r.id}>
                  <p>{r.question}</p>
                  <p className="field-hint">The bot couldn&apos;t answer this during the audit. It is asked again on the next run.</p>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}

function ResultItem({
  siteId,
  botName,
  result: r,
  run,
  levers,
  blocked,
  showShaped = false,
}: {
  siteId: string;
  botName: string;
  result: ResultView;
  run: RunView;
  levers: LeverSnapshot;
  blocked: boolean;
  /** Open "What shaped this answer" at first: on the first problem only, as a run's levers are the same for every answer. */
  showShaped?: boolean;
}) {
  const [fixing, setFixing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const focusLater = useFocusLater();
  const cause = r.likelyCause && r.likelyCause !== "unclear" ? (r.likelyCause as Exclude<LikelyCause, "unclear">) : null;
  const fixButton = `fix-${r.id}`;

  const setVerdict = (v: "good" | "problem" | null) =>
    start(async () => {
      setError(null);
      const out = await setOwnerVerdictAction(siteId, r.id, v);
      if (out.error) setError(out.error);
    });

  return (
    <article className="audit-result" aria-label={`Question: ${r.question}`}>
      {(r.verdict === "problem" || r.ownerVerdict) && (
        <div className="audit-badges">
          {r.verdict === "problem" && <span className="badge badge-warn">Problem</span>}
          {r.isNew && <span className="badge">New since the last run</span>}
          {r.ownerVerdict && (
            <span className="badge">
              {r.ownerVerdict === "good" ? "You marked this fine" : "You marked this wrong"}
              {r.ownerVerdict !== r.reviewerVerdict ? " (the reviewer disagreed)" : ""}
            </span>
          )}
        </div>
      )}

      {r.history.length > 0 && (
        <details className="audit-earlier">
          <summary>Earlier messages ({r.history.length})</summary>
          <ol className="flex flex-col gap-2">
            {r.history.map((t, i) => (
              <li key={i} className={t.role === "user" ? "msg msg-visitor" : "msg msg-bot"}>
                <div className="msg-who">{t.role === "user" ? "Visitor" : botName}</div>
                {t.role === "user" ? <div className="whitespace-pre-wrap">{t.content}</div> : <Markdown text={t.content} />}
              </li>
            ))}
          </ol>
        </details>
      )}
      <div className="msg msg-visitor">
        <div className="msg-who">Visitor</div>
        <div className="whitespace-pre-wrap">{r.question}</div>
      </div>
      <div className="msg msg-bot">
        <div className="msg-who">{botName}</div>
        {r.answer ? <Markdown text={r.answer} /> : <p className="field-hint">No answer.</p>}
        {r.images.length > 0 && (
          <div className="test-images">
            {r.images.map((img) => (
              // eslint-disable-next-line @next/next/no-img-element -- served by the widget's own image route
              <img key={img.id} src={img.url} alt={img.caption} loading="lazy" />
            ))}
          </div>
        )}
        {r.followUps.length > 0 && (
          <div className="audit-followups">
            <span className="field-hint">Follow-up buttons shown:</span>
            <ul className="flex flex-wrap gap-1.5">
              {r.followUps.map((q) => (
                <li key={q} className="badge">
                  {q}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {r.findings.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <ul className="audit-findings" aria-label="What the reviewer found">
            {r.findings.map((f, i) => (
              <li key={i}>
                <strong>{FINDING_LABELS[f.kind]}.</strong> {f.explanation}
              </li>
            ))}
          </ul>
          {cause && (
            <p className="field-hint">
              Likely cause: <a href={causeAnchor(cause)}>{CAUSE_LABELS[cause]}</a>.
            </p>
          )}
        </div>
      )}

      <div className="audit-actions">
        {r.verdict === "problem" && !fixing && !blocked && (
          <button type="button" id={fixButton} onClick={() => setFixing(true)}>
            Suggest a fix
          </button>
        )}
        <div role="group" aria-label="Your verdict" className="audit-actions">
          <button
            type="button"
            className="btn-sm"
            aria-pressed={r.ownerVerdict === "good"}
            disabled={pending}
            onClick={() => setVerdict(r.ownerVerdict === "good" ? null : "good")}
          >
            This is fine
          </button>
          <button
            type="button"
            className="btn-sm"
            aria-pressed={r.ownerVerdict === "problem"}
            disabled={pending}
            onClick={() => setVerdict(r.ownerVerdict === "problem" ? null : "problem")}
          >
            This is wrong
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}

      {fixing && (
        <FixDialog
          siteId={siteId}
          resultId={r.id}
          answer={r.answer}
          levers={levers}
          onClose={() => {
            setFixing(false);
            focusLater(fixButton);
          }}
        />
      )}

      <details className="audit-shaped" open={showShaped}>
        <summary>What shaped this answer</summary>
        <Shaped settings={run.settings} levers={levers} />
        <ReplySources reply={{ role: "assistant", content: r.answer, sources: r.sources, page: r.page }} />
      </details>
    </article>
  );
}

function Since({ changed }: { changed: boolean }) {
  return changed ? <span className="badge">Changed since</span> : null;
}

function EditLink({ lever, what }: { lever: string; what: string }) {
  return (
    <a href={`#lever-${lever}`} className="audit-edit">
      Edit<span className="sr-only"> {what}</span>
    </a>
  );
}

/** The levers the run answered with, each with a link to edit it, marked where it has changed since. */
function Shaped({ settings: s, levers }: { settings: LeverSnapshot; levers: LeverSnapshot }) {
  const style = ANSWER_STYLE_OPTIONS.find((o) => o.value === s.answerStyle);
  const changed = (k: keyof LeverSnapshot) => s[k] !== levers[k];
  return (
    <dl className="audit-levers">
      <div>
        <dt>
          Answer style <Since changed={changed("answerStyle")} />
        </dt>
        <dd>
          <span>{style?.label.replace(" (recommended)", "") ?? s.answerStyle}</span>
          {style && <span className="field-hint">{style.help}</span>}
        </dd>
        <EditLink lever="answerStyle" what="answer style" />
      </div>
      <div>
        <dt>
          Personality <Since changed={changed("personality") || changed("personalityNotes")} />
        </dt>
        <dd>
          <span>{PERSONALITY_PRESETS[s.personality]?.label.replace(" (recommended)", "") ?? s.personality}</span>
          {s.personalityNotes.trim() && <span className="field-hint">Your notes: “{s.personalityNotes.trim()}”</span>}
        </dd>
        <EditLink lever="personality" what="personality" />
      </div>
      <div>
        <dt>
          Guardrails <Since changed={changed("guardrails")} />
        </dt>
        <dd>
          {s.guardrails.trim() ? <p className="audit-rules">{s.guardrails.trim()}</p> : <span className="field-hint">None set</span>}
        </dd>
        <EditLink lever="guardrails" what="guardrails" />
      </div>
      <div>
        <dt>
          Model <Since changed={changed("chatModel")} />
        </dt>
        <dd>{modelLabel(s.chatModel)}</dd>
        <EditLink lever="chatModel" what="model" />
      </div>
    </dl>
  );
}
