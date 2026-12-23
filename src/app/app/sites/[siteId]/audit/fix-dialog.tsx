"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Markdown } from "@/components/Markdown";
import type { ProposedFix } from "@/lib/audit/fix";
import type { LeverSnapshot } from "@/lib/audit/types";
import { PERSONALITIES, PERSONALITY_NOTES_MAX, PERSONALITY_PRESETS, type Personality } from "@/lib/chat/personality";
import { ANSWER_STYLE_OPTIONS, type AnswerStyle } from "@/lib/chat/style";
import { currentPreview, type PreviewFor } from "./client-logic";
import { applyFixAction, previewFixAction, suggestFixAction, undoChangeAction } from "./fix-actions";
import { FINDING_LABELS, GUARDRAILS_MAX, LEVER_LABELS } from "./labels";
import { startAuditAction } from "./run-actions";

// Design: the fix is an inline region under the answer, not a modal: the owner keeps the wrong answer and its
// levers in view while describing the right one. Steps reveal in place (words → suggested change → preview →
// applied); each step has one primary action and a plain Cancel. Focus follows the steps: the heading on
// open and at each step, Apply once a preview is in; one status region, mounted throughout, announces each
// result.

/**
 * Lines added and removed between two texts, as a compact list. Line-level only: guardrails and notes are
 * edited a line at a time, and the owner reads "+" and "−" faster than a character diff.
 */
export function LineDiff({ before, after }: { before: string; after: string }) {
  const was = before.split("\n").map((l) => l.trim()).filter(Boolean);
  const now = after.split("\n").map((l) => l.trim()).filter(Boolean);
  const added = now.filter((l) => !was.includes(l));
  const removed = was.filter((l) => !now.includes(l));
  if (added.length === 0 && removed.length === 0) return <p className="field-hint">No lines changed.</p>;
  return (
    <ul className="audit-diff" aria-label="Lines changed">
      {removed.map((l, i) => (
        <li key={`r${i}`} className="audit-diff-del">
          <span className="sr-only">Removed: </span>
          {l}
        </li>
      ))}
      {added.map((l, i) => (
        <li key={`a${i}`} className="audit-diff-add">
          <span className="sr-only">Added: </span>
          {l}
        </li>
      ))}
    </ul>
  );
}

type Step = "words" | "change" | "applied";

export function FixDialog({
  siteId,
  resultId,
  answer,
  levers,
  onClose,
}: {
  siteId: string;
  resultId: string;
  /** The answer being fixed, shown as "Before" beside the preview. */
  answer: string;
  /** The levers as they are now: what a suggested change is compared with. */
  levers: LeverSnapshot;
  onClose: () => void;
}) {
  const id = useId();
  const [step, setStep] = useState<Step>("words");
  const [words, setWords] = useState("");
  const [fix, setFix] = useState<ProposedFix | null>(null);
  const [preview, setPreview] = useState<PreviewFor | null>(null);
  const [changeId, setChangeId] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [status, setStatus] = useState("");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  // Only a preview of the change exactly as it is now counts; one made for an earlier version is stale.
  const shown = currentPreview(preview, fix);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);
  // Apply takes focus once per preview, after the step has finished (until then it is disabled and can't
  // hold focus); later re-renders with the same preview leave focus where the owner put it.
  const focusedFor = useRef<object | null>(null);
  useEffect(() => {
    if (!shown || pending || focusedFor.current === shown) return;
    focusedFor.current = shown;
    applyRef.current?.focus();
  }, [shown, pending]);

  /** Runs one step: the status line says what is happening, then what came of it. */
  function act(label: string, fn: () => Promise<string>) {
    setError(null);
    setStatus(label);
    start(async () => {
      setStatus(await fn());
    });
  }

  const suggest = () =>
    act("Suggesting a change…", async () => {
      const out = await suggestFixAction(siteId, resultId, words);
      if ("error" in out) return failed(out.error);
      setFix(out.fix);
      setPreview(null);
      setStep("change");
      return `A change is suggested: ${LEVER_LABELS[out.fix.lever]}. ${out.fix.explanation}`;
    });

  const runPreview = () =>
    fix &&
    act("Asking the question again with this change…", async () => {
      const made = fix;
      const out = await previewFixAction(siteId, resultId, made);
      if ("error" in out) return failed(out.error);
      setPreview({ for: made, out });
      const verdict = !out.review
        ? "The reviewer could not check it."
        : out.review.verdict === "good"
          ? "The reviewer finds it good."
          : "The reviewer still sees a problem.";
      return `Preview ready. ${verdict}`;
    });

  const apply = () =>
    fix &&
    shown &&
    act("Applying…", async () => {
      const out = await applyFixAction(siteId, resultId, fix, fix.expectation);
      if ("error" in out) return failed(out.error);
      setChangeId(out.changeId);
      setStep("applied");
      return "Applied.";
    });

  const undo = () =>
    changeId &&
    act("Undoing…", async () => {
      const out = await undoChangeAction(siteId, changeId);
      if ("error" in out) return failed(out.error);
      setNote("Undone. The setting is back as it was.");
      setChangeId(null);
      return "Undone.";
    });

  const rerunAll = () =>
    act("Starting the audit…", async () => {
      const out = await startAuditAction(siteId);
      if (out.error) return failed(out.error);
      onClose();
      return "";
    });

  function failed(message: string): string {
    setError(message);
    return "";
  }

  return (
    <section className="audit-fix" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="audit-fix-title">
        Suggest a fix
      </h4>

      {step === "words" && (
        <div className="field">
          <label htmlFor={`${id}-words`}>What should the answer have said? (optional)</label>
          <textarea
            id={`${id}-words`}
            rows={3}
            maxLength={500}
            value={words}
            onChange={(e) => setWords(e.target.value)}
            placeholder="e.g. Recommend the care routine for healthy hair; never say she doesn't need our products."
            aria-describedby={`${id}-words-help`}
          />
          <p id={`${id}-words-help`} className="field-hint">
            The suggestion follows your words. Nothing changes until you apply it.
          </p>
        </div>
      )}

      {step === "change" && fix && (
        <div className="flex flex-col gap-4">
          <p className="max-w-[72ch]">
            <strong>Suggested change: {LEVER_LABELS[fix.lever]}.</strong> {fix.explanation}
          </p>
          {/* Locked while a step runs, so nothing is edited under a preview or an apply in flight. */}
          <fieldset disabled={pending} className="flex min-w-0 flex-col gap-4">
            <legend className="sr-only">The change</legend>
            <ChangeEditor fix={fix} levers={levers} onChange={setFix} idBase={id} />
            <div className="field">
              <label htmlFor={`${id}-expect`}>What a good answer must do</label>
              <textarea
                id={`${id}-expect`}
                rows={2}
                maxLength={500}
                value={fix.expectation}
                onChange={(e) => setFix({ ...fix, expectation: e.target.value })}
                aria-describedby={`${id}-expect-help`}
              />
              <p id={`${id}-expect-help`} className="field-hint">
                Saved with this question, so every audit checks the answer still does this.
              </p>
            </div>
          </fieldset>
          {preview && !shown && <p className="field-hint">You changed it since the preview. Preview it again to apply it.</p>}
          {shown && (
            <div className="flex flex-col gap-3">
              <div className="audit-compare">
                <div className="msg msg-bot">
                  <div className="msg-who">Before</div>
                  <Markdown text={answer} />
                </div>
                <div className="msg msg-bot">
                  <div className="msg-who">With this change</div>
                  <Markdown text={shown.reply.answer} />
                </div>
              </div>
              {shown.review ? (
                shown.review.verdict === "good" ? (
                  <p className="notice notice-ok text-sm">
                    <span className="lamp lamp-ok" aria-hidden="true" />
                    <span>The reviewer finds this answer good.</span>
                  </p>
                ) : (
                  <div className="notice notice-warn text-sm">
                    <span className="lamp lamp-warn" aria-hidden="true" />
                    <div>
                      <p>The reviewer still sees a problem:</p>
                      <ul className="audit-findings">
                        {shown.review.findings.map((f, i) => (
                          <li key={i}>
                            <strong>{FINDING_LABELS[f.kind]}.</strong> {f.explanation}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )
              ) : (
                <p className="field-hint">The reviewer could not check this answer. Read it and decide.</p>
              )}
            </div>
          )}
        </div>
      )}

      {step === "applied" && (
        <div className={changeId ? "notice notice-ok text-sm" : "notice text-sm"} role="status">
          <span className={changeId ? "lamp lamp-ok" : "lamp"} aria-hidden="true" />
          <span>
            {note ??
              "Applied, and the question is saved with what a good answer must do. Run all saved questions again to check no other answer got worse."}
          </span>
        </div>
      )}

      {error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      <p role="status" className="settings-status">
        {status}
      </p>

      <div className="audit-actions">
        {step === "words" && (
          <button type="button" className="btn-primary" onClick={suggest} disabled={pending} aria-busy={pending || undefined}>
            Suggest a change
          </button>
        )}
        {step === "change" &&
          (shown ? (
            <button type="button" ref={applyRef} className="btn-primary" onClick={apply} disabled={pending}>
              Apply this change
            </button>
          ) : (
            <button type="button" className="btn-primary" onClick={runPreview} disabled={pending}>
              Preview the answer
            </button>
          ))}
        {step === "change" && shown && (
          <button type="button" onClick={runPreview} disabled={pending}>
            Preview again
          </button>
        )}
        {step === "applied" && changeId && (
          <>
            <button type="button" className="btn-primary" onClick={rerunAll} disabled={pending}>
              Re-run all questions
            </button>
            <button type="button" onClick={undo} disabled={pending}>
              Undo
            </button>
          </>
        )}
        <button type="button" className="btn-ghost" onClick={onClose} disabled={pending}>
          {step === "applied" ? "Close" : "Cancel"}
        </button>
      </div>
    </section>
  );
}

/** The suggested change, editable: the lever's new value, shown against what it is now. */
function ChangeEditor({
  fix,
  levers,
  onChange,
  idBase,
}: {
  fix: ProposedFix;
  levers: LeverSnapshot;
  onChange: (f: ProposedFix) => void;
  idBase: string;
}) {
  const fid = `${idBase}-change`;
  switch (fix.lever) {
    case "guardrails":
      return (
        <div className="field">
          <LineDiff before={levers.guardrails} after={fix.after} />
          <label htmlFor={fid}>Guardrails after the change</label>
          <textarea
            id={fid}
            rows={6}
            maxLength={GUARDRAILS_MAX}
            value={fix.after}
            onChange={(e) => onChange({ ...fix, after: e.target.value })}
            aria-describedby={`${fid}-count`}
          />
          <p id={`${fid}-count`} className="field-hint">
            {fix.after.length.toLocaleString("en")} / 2,000 characters
          </p>
        </div>
      );
    case "personalityNotes":
      return (
        <div className="field">
          <LineDiff before={levers.personalityNotes} after={fix.after} />
          <label htmlFor={fid}>Personality notes after the change</label>
          <textarea
            id={fid}
            rows={3}
            maxLength={PERSONALITY_NOTES_MAX}
            value={fix.after}
            onChange={(e) => onChange({ ...fix, after: e.target.value })}
          />
        </div>
      );
    case "knowledge":
      return (
        <div className="flex flex-col gap-3">
          <p className="field-hint">Adds this as a note in Knowledge, which the bot uses like any other page.</p>
          <div className="field">
            <label htmlFor={`${fid}-title`}>Fact title</label>
            <input
              id={`${fid}-title`}
              maxLength={200}
              value={fix.title}
              onChange={(e) => onChange({ ...fix, title: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor={`${fid}-text`}>Fact</label>
            <textarea id={`${fid}-text`} rows={4} value={fix.text} onChange={(e) => onChange({ ...fix, text: e.target.value })} />
          </div>
        </div>
      );
    case "answerStyle":
      return (
        <div className="field">
          <label htmlFor={fid}>
            Answer style, now {ANSWER_STYLE_OPTIONS.find((o) => o.value === levers.answerStyle)?.label ?? levers.answerStyle}
          </label>
          <select id={fid} value={fix.after} onChange={(e) => onChange({ ...fix, after: e.target.value as AnswerStyle })}>
            {ANSWER_STYLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      );
    case "personality":
      return (
        <div className="field">
          <label htmlFor={fid}>Personality, now {PERSONALITY_PRESETS[levers.personality].label}</label>
          <select id={fid} value={fix.after} onChange={(e) => onChange({ ...fix, after: e.target.value as Personality })}>
            {PERSONALITIES.map((p) => (
              <option key={p} value={p}>
                {PERSONALITY_PRESETS[p].label}
              </option>
            ))}
          </select>
        </div>
      );
  }
}
