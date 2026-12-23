"use client";

import Link from "next/link";
import { useState, useTransition, type FormEvent } from "react";
import { MODEL_OPTIONS, modelLabel } from "@/lib/ai/models";
import type { LeverSnapshot } from "@/lib/audit/types";
import { PERSONALITIES, PERSONALITY_NOTES_MAX, PERSONALITY_PRESETS, type Personality } from "@/lib/chat/personality";
import { ANSWER_STYLE_OPTIONS, type AnswerStyle } from "@/lib/chat/style";
import type { LeversInput } from "@/lib/site-settings";
import { Choice, FormFooter } from "../settings/parts";
import { addFactAction, rerunCaseAction, saveLeversAction, undoChangeAction } from "./fix-actions";
import { LineDiff } from "./fix-dialog";
import { GUARDRAILS_MAX, LEVER_LABELS, plural, type ChangeLever } from "./labels";
import { startAuditAction } from "./run-actions";

// Design: the levers are the same controls as Settings (choice rows, the guardrails field), in a side column
// so they stay in reach while reading answers; each field carries an id that "What shaped this answer" links
// to. After a save, the next step (check the answers again) appears right under the Save button. Adding a
// fact and the recent changes follow as two quieter ruled groups.

export type ChangeView = {
  id: string;
  lever: ChangeLever;
  before: string | null;
  after: string | null;
  /** For a fact: its knowledge title, while the fact still exists. */
  factTitle: string | null;
  fromFix: boolean;
  when: string;
  undone: boolean;
};

type Props = {
  siteId: string;
  levers: LeverSnapshot;
  changes: ChangeView[];
  /** The latest finished run's problem results, for "Re-run problem questions". */
  problemIds: string[];
  canRerun: boolean;
  knowledgeHref: string;
};

export function LeversPanel({ siteId, levers, changes, problemIds, canRerun, knowledgeHref }: Props) {
  const [state, setState] = useState<{ error?: string; saved?: boolean }>({});
  const [pending, start] = useTransition();

  return (
    <aside className="panel audit-levers-panel" aria-labelledby="levers-title">
      <header className="panel-head">
        <h3 id="levers-title">Levers</h3>
      </header>
      <div className="settings-body">
        <p className="text-sm text-ink-muted">
          The settings that shape every answer. They are the same as in Settings; a change here is saved there too, and
          you can undo it below.
        </p>
        {/* Remounted when the saved levers change (an undo or an applied fix), so the fields show them. */}
        <LeversForm
          key={JSON.stringify(levers)}
          levers={levers}
          state={state}
          pending={pending}
          onSave={(input) =>
            start(async () => {
              const out = await saveLeversAction(siteId, input);
              setState("error" in out ? { error: out.error } : { saved: true });
            })
          }
        />
        {state.saved && !pending && <Rerun siteId={siteId} problemIds={problemIds} canRerun={canRerun} />}
        <AddFact siteId={siteId} knowledgeHref={knowledgeHref} />
        <RecentChanges siteId={siteId} changes={changes} />
      </div>
    </aside>
  );
}

function LeversForm({
  levers,
  state,
  pending,
  onSave,
}: {
  levers: LeverSnapshot;
  state: { error?: string; saved?: boolean };
  pending: boolean;
  onSave: (input: LeversInput) => void;
}) {
  const [guardrails, setGuardrails] = useState(levers.guardrails);
  const [dirty, setDirty] = useState(false);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const model = f.get("chatModel");
    setDirty(false);
    onSave({
      answerStyle: String(f.get("answerStyle") ?? "") as AnswerStyle,
      personality: String(f.get("personality") ?? "") as Personality,
      personalityNotes: String(f.get("personalityNotes") ?? ""),
      guardrails,
      // A site left on the server's default model has no choice checked: it stays as it is.
      ...(typeof model === "string" ? { chatModel: model as LeversInput["chatModel"] } : {}),
    });
  }

  return (
    <form onSubmit={submit} onChange={() => setDirty(true)} className="form-stack">
      <fieldset id="lever-answerStyle" className="audit-anchor">
        <legend>Answer style</legend>
        <div className="choices">
          {ANSWER_STYLE_OPTIONS.map((o) => (
            <Choice
              key={o.value}
              name="answerStyle"
              value={o.value}
              label={o.label}
              help={o.help}
              defaultChecked={levers.answerStyle === o.value}
            />
          ))}
        </div>
      </fieldset>
      <fieldset id="lever-personality" className="audit-anchor">
        <legend>Personality</legend>
        <div className="choices">
          {PERSONALITIES.map((p) => (
            <Choice
              key={p}
              name="personality"
              value={p}
              label={PERSONALITY_PRESETS[p].label}
              help={PERSONALITY_PRESETS[p].help}
              defaultChecked={levers.personality === p}
            />
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="lever-personalityNotes">Personality, in your own words (optional)</label>
        <textarea
          id="lever-personalityNotes"
          name="personalityNotes"
          className="audit-anchor"
          rows={3}
          maxLength={PERSONALITY_NOTES_MAX}
          defaultValue={levers.personalityNotes}
        />
      </div>
      <div className="field">
        <label htmlFor="lever-guardrails">Guardrails</label>
        <textarea
          id="lever-guardrails"
          name="guardrails"
          className="audit-anchor"
          rows={6}
          maxLength={GUARDRAILS_MAX}
          value={guardrails}
          onChange={(e) => setGuardrails(e.target.value)}
          aria-describedby="lever-guardrails-help lever-guardrails-count"
          placeholder="e.g. Never tell a visitor they don't need our products; recommend the routine that suits their hair."
        />
        <p id="lever-guardrails-help" className="field-hint">
          Your shop&apos;s rules, one per line. The bot follows them in every answer.
        </p>
        <p id="lever-guardrails-count" className="field-hint audit-num">
          {guardrails.length.toLocaleString("en")} / 2,000 characters
        </p>
      </div>
      <fieldset id="lever-chatModel" className="audit-anchor">
        <legend>Model</legend>
        {!MODEL_OPTIONS.some((o) => o.value === levers.chatModel) && (
          <p className="field-hint">Now: {modelLabel(levers.chatModel)}, the default.</p>
        )}
        <div className="choices">
          {MODEL_OPTIONS.map((o) => (
            <Choice
              key={o.value}
              name="chatModel"
              value={o.value}
              label={o.label}
              help={o.help}
              defaultChecked={levers.chatModel === o.value}
            />
          ))}
        </div>
      </fieldset>
      <FormFooter plain label="Save changes" pending={pending} state={state} dirty={dirty} savedText="Saved" />
    </form>
  );
}

/** After a save: ask the problem questions again with the new settings, or start a full audit. */
function Rerun({ siteId, problemIds, canRerun }: { siteId: string; problemIds: string[]; canRerun: boolean }) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!canRerun) return null;

  const rerunProblems = () =>
    start(async () => {
      setError(null);
      let good = 0;
      let still = 0;
      for (const [i, id] of problemIds.entries()) {
        setStatus(`Asking again: ${i + 1} of ${problemIds.length}…`);
        const out = await rerunCaseAction(siteId, id);
        if ("error" in out) {
          setStatus(null);
          setError(out.error);
          return;
        }
        if (out.review?.verdict === "good") good++;
        else still++;
      }
      setStatus(
        `${plural(problemIds.length, "problem question")} asked again: ${good} now look good, ${still} still ${still === 1 ? "has a problem" : "have problems"}. Run a full audit to save the results.`,
      );
    });

  const rerunAll = () =>
    start(async () => {
      setError(null);
      const out = await startAuditAction(siteId);
      if (out.error) setError(out.error);
      else setStatus("Audit started. The results appear on the left as they come in.");
    });

  return (
    <div className="audit-rerun">
      <p className="text-sm">Check the answers with your new settings:</p>
      <div className="audit-actions">
        {problemIds.length > 0 && (
          <button type="button" className="btn-sm" onClick={rerunProblems} disabled={pending}>
            Re-run problem questions
          </button>
        )}
        <button type="button" className="btn-sm" onClick={rerunAll} disabled={pending}>
          Re-run all
        </button>
      </div>
      <p role="status" className="settings-status">
        {status}
      </p>
      {error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
    </div>
  );
}

function AddFact({ siteId, knowledgeHref }: { siteId: string; knowledgeHref: string }) {
  const [state, setState] = useState<{ error?: string; saved?: boolean }>({});
  const [pending, start] = useTransition();

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    start(async () => {
      const out = await addFactAction(siteId, { title: String(f.get("title") ?? ""), text: String(f.get("text") ?? "") });
      if ("error" in out) return setState({ error: out.error });
      form.reset();
      setState({ saved: true });
    });
  }

  return (
    <form onSubmit={submit} className="settings-group" aria-labelledby="add-fact-title">
      <h4 id="add-fact-title">Add a fact</h4>
      <p className="field-hint">
        Something the bot should know, in plain words. It is saved as a note in{" "}
        <Link href={knowledgeHref}>Knowledge</Link> and is ready to use within a minute.
      </p>
      <div className="field">
        <label htmlFor="fact-title">Title</label>
        <input id="fact-title" name="title" required maxLength={200} placeholder="e.g. Who the colour-care line is for" />
      </div>
      <div className="field">
        <label htmlFor="fact-text">Fact</label>
        <textarea
          id="fact-text"
          name="text"
          required
          rows={3}
          placeholder="e.g. The colour-care line is for coloured hair. For hair that has never been coloured, recommend the daily care routine."
        />
      </div>
      {state.error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{state.error}</span>
        </p>
      )}
      <div className="audit-actions">
        <button type="submit" disabled={pending} aria-busy={pending || undefined}>
          {pending ? "Adding…" : "Add fact"}
        </button>
        <p role="status" className="settings-status settings-status-ok">
          {state.saved && !pending ? "Added. You can undo it below." : ""}
        </p>
      </div>
    </form>
  );
}

function choiceLabel(lever: ChangeLever, value: string | null): string {
  if (value === null || value === "") return "none";
  if (lever === "answerStyle") return ANSWER_STYLE_OPTIONS.find((o) => o.value === value)?.label.replace(" (recommended)", "") ?? value;
  if (lever === "personality") return PERSONALITY_PRESETS[value as Personality]?.label.replace(" (recommended)", "") ?? value;
  if (lever === "chatModel") return modelLabel(value);
  return value;
}

function ChangeSummary({ c }: { c: ChangeView }) {
  if (c.lever === "knowledge") return <span>Added a fact{c.factTitle ? `: ${c.factTitle}` : ""}</span>;
  if (c.lever === "guardrails" || c.lever === "personalityNotes") {
    return (
      <>
        <span>{LEVER_LABELS[c.lever]} edited</span>
        <LineDiff before={c.before ?? ""} after={c.after ?? ""} />
      </>
    );
  }
  return (
    <span>
      {LEVER_LABELS[c.lever]}: {choiceLabel(c.lever, c.before)} → {choiceLabel(c.lever, c.after)}
    </span>
  );
}

function RecentChanges({ siteId, changes }: { siteId: string; changes: ChangeView[] }) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  if (changes.length === 0) return null;

  const undo = (id: string) =>
    start(async () => {
      const out = await undoChangeAction(siteId, id);
      setErrors((e) => {
        const rest = { ...e };
        delete rest[id];
        return "error" in out ? { ...rest, [id]: out.error } : rest;
      });
    });

  return (
    <section className="settings-group" aria-labelledby="changes-title">
      <h4 id="changes-title">Recent changes</h4>
      <ol className="audit-changes">
        {changes.map((c) => (
          <li key={c.id}>
            <div className="audit-change-text">
              <ChangeSummary c={c} />
              <span className="field-hint">
                {c.when}
                {c.fromFix ? " · from a suggested fix" : ""}
              </span>
              {errors[c.id] && (
                <p role="alert" className="settings-error">
                  <span className="lamp lamp-crit" aria-hidden="true" />
                  <span>{errors[c.id]}</span>
                </p>
              )}
            </div>
            {c.undone ? (
              <span className="badge">Undone</span>
            ) : (
              <button type="button" className="btn-sm" onClick={() => undo(c.id)} disabled={pending}>
                Undo
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
