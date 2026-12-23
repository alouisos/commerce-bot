"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import type { CaseInput } from "@/lib/audit/cases";
import type { AuditTurn } from "@/lib/audit/types";
import { archiveCaseAction, saveCasesAction, updateCaseAction } from "./case-actions";
import { historyComplete } from "./client-logic";
import { ORIGIN_LABELS, plural } from "./labels";
import { suggestCasesAction } from "./suggest-actions";
import { useFocusLater } from "./use-focus-later";

// Design: the saved questions are a plain ruled list (question first, what a good answer must do beneath in
// subtle ink, a small origin badge). Adding, editing and reviewing suggestions all open the same editor in
// place. While the list is empty, "Suggest questions" is the page's one primary action; afterwards Run audit
// is, so both list actions drop to the outlined button. An editor takes focus at its heading when it opens and
// gives it back to the button that opened it when it closes.

export type CaseView = {
  id: string;
  history: AuditTurn[];
  question: string;
  expectation: string;
  origin: CaseInput["origin"];
  pageSourceId: string | null;
};

type Page = { id: string; title: string; url: string };
type Props = {
  siteId: string;
  cases: CaseView[];
  pages: Page[];
  maxCases: number;
  messageMax: number;
  blocked: boolean;
  /** The site's default language: where the question-language choice starts. */
  defaultLanguage: string;
};

const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "el", label: "Ελληνικά" },
] as const;

const MAX_TURNS = 6;
const toInput = (c: CaseView | CaseInput): CaseInput => ({
  history: c.history,
  question: c.question,
  expectation: c.expectation,
  origin: c.origin,
  pageSourceId: c.pageSourceId,
});

export function TestSet({ siteId, cases, pages, maxCases, messageMax, blocked, defaultLanguage }: Props) {
  const [language, setLanguage] = useState<string>(defaultLanguage === "el" ? "el" : "en");
  const [mode, setMode] = useState<"list" | "add" | "review">("list");
  const [editing, setEditing] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<{ input: CaseInput; keep: boolean }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const focusLater = useFocusLater();
  const room = maxCases - cases.length;
  const empty = cases.length === 0;
  const closeAdd = () => {
    setMode("list");
    focusLater("audit-add-question");
  };
  const closeEdit = (caseId: string) => {
    setEditing(null);
    focusLater(`audit-edit-${caseId}`);
  };

  const suggest = () =>
    start(async () => {
      setError(null);
      const out = await suggestCasesAction(siteId, language);
      if ("error" in out) return setError(out.error);
      setSuggestions(out.cases.map((input, i) => ({ input, keep: i < room })));
      setMode("review");
    });

  const archive = (id: string) =>
    start(async () => {
      setError(null);
      const out = await archiveCaseAction(siteId, id);
      if (out.error) setError(out.error);
    });

  return (
    <section className="panel" aria-labelledby="test-set-title">
      <header className="panel-head">
        <h3 id="test-set-title">Saved questions</h3>
        <span className="text-sm text-ink-muted audit-num">
          {cases.length} of {maxCases}
        </span>
      </header>
      <div className="panel-body flex flex-col gap-4">
        {empty && mode === "list" && (
          <p className="max-w-[72ch] text-ink-muted">
            No saved questions yet. Each audit asks every saved question again, so an answer that goes wrong later shows
            up. A question can start with a short conversation, such as the bot asking whether the hair is coloured and
            the visitor answering.
          </p>
        )}
        {mode === "list" && (
          <div className="audit-actions">
            <button
              type="button"
              id="audit-suggest-questions"
              className={empty ? "btn-primary" : undefined}
              onClick={suggest}
              disabled={pending || blocked || room <= 0}
              aria-busy={pending || undefined}
            >
              {pending ? "Suggesting…" : "Suggest questions"}
            </button>
            <fieldset className="audit-lang" disabled={pending}>
              <legend className="sr-only">Question language</legend>
              {LANGUAGES.map((l) => (
                <label key={l.code} lang={l.code}>
                  <input
                    type="radio"
                    name="audit-question-language"
                    value={l.code}
                    checked={language === l.code}
                    onChange={() => setLanguage(l.code)}
                  />
                  {l.label}
                </label>
              ))}
            </fieldset>
            <button type="button" id="audit-add-question" onClick={() => setMode("add")} disabled={pending || room <= 0}>
              Add a question
            </button>
            {room <= 0 && <p className="field-hint">The test set is full. Archive a question to add another.</p>}
          </div>
        )}
        {error && (
          <p role="alert" className="settings-error">
            <span className="lamp lamp-crit" aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        {mode === "add" && (
          <CaseEditor
            title="Add a question"
            initial={{ history: [], question: "", expectation: "", origin: "owner", pageSourceId: null }}
            pages={pages}
            messageMax={messageMax}
            onCancel={closeAdd}
            onSave={async (input) => {
              const out = await saveCasesAction(siteId, [input]);
              if (!out.error) closeAdd();
              return out.error ?? null;
            }}
          />
        )}

        {mode === "review" && (
          <SuggestionReview
            siteId={siteId}
            suggestions={suggestions}
            setSuggestions={setSuggestions}
            room={room}
            pages={pages}
            messageMax={messageMax}
            onDone={() => {
              setMode("list");
              focusLater("audit-suggest-questions");
            }}
          />
        )}

        {cases.length > 0 && (
          <ol className="audit-list" aria-label="Saved questions">
            {cases.map((c) => (
              <li key={c.id}>
                {editing === c.id ? (
                  <CaseEditor
                    title="Edit question"
                    initial={toInput(c)}
                    pages={pages}
                    messageMax={messageMax}
                    onCancel={() => closeEdit(c.id)}
                    onSave={async (input) => {
                      const out = await updateCaseAction(siteId, c.id, input);
                      if (!out.error) closeEdit(c.id);
                      return out.error ?? null;
                    }}
                  />
                ) : (
                  <div className="audit-case">
                    <CaseSummary c={c} pages={pages} />
                    <div className="audit-actions">
                      <button
                        type="button"
                        id={`audit-edit-${c.id}`}
                        className="btn-sm"
                        onClick={() => setEditing(c.id)}
                        disabled={pending}
                      >
                        Edit<span className="sr-only"> question: {c.question}</span>
                      </button>
                      <button type="button" className="btn-sm btn-danger-quiet" onClick={() => archive(c.id)} disabled={pending}>
                        Archive<span className="sr-only"> question: {c.question}</span>
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function CaseSummary({ c, pages }: { c: CaseInput; pages: Page[] }) {
  const page = c.pageSourceId ? pages.find((p) => p.id === c.pageSourceId) : null;
  return (
    <div className="audit-case-text">
      <p className="audit-case-q">{c.question}</p>
      <div className="audit-badges">
        <span className="badge">{ORIGIN_LABELS[c.origin]}</span>
        {c.history.length > 0 && <span className="badge">after {plural(c.history.length, "earlier message")}</span>}
        {page && <span className="badge">on {page.title || page.url}</span>}
      </div>
      {c.expectation && <p className="field-hint">A good answer: {c.expectation}</p>}
    </div>
  );
}

export function SuggestionReview({
  siteId,
  suggestions,
  setSuggestions,
  room,
  pages,
  messageMax,
  onDone,
}: {
  siteId: string;
  suggestions: { input: CaseInput; keep: boolean }[];
  setSuggestions: (s: { input: CaseInput; keep: boolean }[]) => void;
  room: number;
  pages: Page[];
  messageMax: number;
  onDone: () => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const focusLater = useFocusLater();
  const kept = suggestions.filter((s) => s.keep);
  const closeEdit = (i: number) => {
    setEditing(null);
    focusLater(`audit-suggestion-edit-${i}`);
  };

  const save = () =>
    start(async () => {
      setError(null);
      const out = await saveCasesAction(
        siteId,
        kept.map((s) => s.input),
      );
      if (out.error) return setError(out.error);
      setSuggestions([]);
      onDone();
    });

  return (
    <div className="audit-review" role="group" aria-labelledby="review-title">
      <h4 id="review-title" className="audit-fix-title">
        Suggested questions
      </h4>
      <p className="field-hint">
        Tick the ones to keep and edit any of them. Nothing is saved until you save. Room for {plural(room, "more question")}.
      </p>
      <ol className="audit-list">
        {suggestions.map((s, i) =>
          editing === i ? (
            <li key={i}>
              <CaseEditor
                title="Edit suggestion"
                initial={s.input}
                pages={pages}
                messageMax={messageMax}
                saveLabel="Done"
                onCancel={() => closeEdit(i)}
                onSave={async (input) => {
                  setSuggestions(suggestions.map((x, j) => (j === i ? { ...x, input } : x)));
                  closeEdit(i);
                  return null;
                }}
              />
            </li>
          ) : (
            <li key={i} className="audit-case">
              <label className="audit-pick">
                <input
                  type="checkbox"
                  checked={s.keep}
                  onChange={(e) => setSuggestions(suggestions.map((x, j) => (j === i ? { ...x, keep: e.target.checked } : x)))}
                />
                <span className="sr-only">Keep: {s.input.question}</span>
              </label>
              <CaseSummary c={s.input} pages={pages} />
              <button type="button" id={`audit-suggestion-edit-${i}`} className="btn-sm" onClick={() => setEditing(i)}>
                Edit<span className="sr-only"> suggestion: {s.input.question}</span>
              </button>
            </li>
          ),
        )}
      </ol>
      {error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      {kept.length > room && <p className="field-hint">That is more than there is room for. Untick some.</p>}
      <div className="audit-actions">
        <button
          type="button"
          className="btn-primary"
          onClick={save}
          disabled={pending || kept.length === 0 || kept.length > room || editing !== null}
        >
          {pending ? "Saving…" : `Save ${plural(kept.length, "question")}`}
        </button>
        <button
          type="button"
          className="btn-ghost"
          onClick={() => {
            setSuggestions([]);
            onDone();
          }}
          disabled={pending}
        >
          Discard
        </button>
      </div>
    </div>
  );
}

/** One question with its earlier messages, what a good answer must do and the page it is asked on. */
export function CaseEditor({
  title,
  initial,
  pages,
  messageMax,
  saveLabel = "Save question",
  onSave,
  onCancel,
}: {
  title: string;
  initial: CaseInput;
  pages: Page[];
  messageMax: number;
  saveLabel?: string;
  /** Returns an error message, or null when saved. */
  onSave: (input: CaseInput) => Promise<string | null>;
  onCancel: () => void;
}) {
  const id = useId();
  const [history, setHistory] = useState<AuditTurn[]>(initial.history);
  const [question, setQuestion] = useState(initial.question);
  const [expectation, setExpectation] = useState(initial.expectation);
  const [pageSourceId, setPageSourceId] = useState(initial.pageSourceId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nextRole: AuditTurn["role"] = history.length % 2 === 0 ? "user" : "assistant";
  const complete = historyComplete(history);

  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const save = () =>
    start(async () => {
      setError(null);
      const err = await onSave({ history, question, expectation, origin: initial.origin, pageSourceId: pageSourceId || null });
      if (err) setError(err);
    });

  return (
    <div className="audit-editor" role="group" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} ref={headingRef} tabIndex={-1} className="audit-fix-title">
        {title}
      </h4>
      <fieldset className="flex flex-col gap-2">
        <legend>Earlier messages (optional)</legend>
        <p className="field-hint">
          For a question asked partway through a conversation. They alternate, starting with the visitor and ending
          with the bot&apos;s reply, up to {MAX_TURNS}.
        </p>
        {history.map((t, i) => (
          <div key={i} className="field">
            <label htmlFor={`${id}-turn-${i}`}>{t.role === "user" ? "Visitor" : "Bot"}</label>
            <textarea
              id={`${id}-turn-${i}`}
              rows={2}
              value={t.content}
              onChange={(e) => setHistory(history.map((x, j) => (j === i ? { ...x, content: e.target.value } : x)))}
            />
          </div>
        ))}
        <div className="audit-actions">
          {history.length < MAX_TURNS && (
            <button type="button" className="btn-sm" onClick={() => setHistory([...history, { role: nextRole, content: "" }])}>
              {nextRole === "user" ? "Add a visitor message" : "Add the bot's reply"}
            </button>
          )}
          {history.length > 0 && (
            <button type="button" className="btn-sm btn-ghost" onClick={() => setHistory(history.slice(0, -1))}>
              Remove the last message
            </button>
          )}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor={`${id}-q`}>The visitor&apos;s question</label>
        <textarea
          id={`${id}-q`}
          rows={2}
          required
          maxLength={messageMax}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Which shampoo suits hair that has never been coloured?"
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-e`}>What a good answer must do (optional)</label>
        <textarea
          id={`${id}-e`}
          rows={2}
          maxLength={500}
          value={expectation}
          onChange={(e) => setExpectation(e.target.value)}
          placeholder="Recommends the care routine for healthy hair; never says she doesn't need products."
        />
      </div>
      <div className="field">
        <label htmlFor={`${id}-p`}>Asked on</label>
        <select id={`${id}-p`} value={pageSourceId} onChange={(e) => setPageSourceId(e.target.value)}>
          <option value="">Home page</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title || p.url} — {p.url}
            </option>
          ))}
        </select>
      </div>
      {!complete && (
        <p id={`${id}-incomplete`} className="field-hint">
          The earlier messages must end with the bot&apos;s reply: add it, or remove the last message.
        </p>
      )}
      {error && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}
      <div className="audit-actions">
        <button
          type="button"
          className="btn-primary"
          onClick={save}
          disabled={pending || !complete}
          aria-describedby={complete ? undefined : `${id}-incomplete`}
          aria-busy={pending || undefined}
        >
          {pending ? "Saving…" : saveLabel}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </button>
      </div>
    </div>
  );
}
