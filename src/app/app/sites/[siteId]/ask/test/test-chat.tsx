"use client";

import { useActionState, useState, type KeyboardEvent } from "react";
import { Markdown } from "@/components/Markdown";
import { testChatAction, type TestChatState } from "./actions";

/** Enter sends; Shift+Enter makes a new line. */
function sendOnEnter(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
}

const percent = (n: number) => `${Math.round(n * 100)}%`;

export function TestChat({
  siteId,
  botName,
  pages,
  weights,
  siteWeight,
  messageMax,
  disabled = false,
}: {
  siteId: string;
  botName: string;
  pages: { id: string; title: string; url: string }[];
  weights: { value: number; label: string }[];
  siteWeight: number;
  messageMax: number;
  disabled?: boolean;
}) {
  const [state, action, pending] = useActionState<TestChatState, FormData>(testChatAction.bind(null, siteId), {
    messages: [],
  });
  // Controlled, so they stay as chosen when the form resets after each message.
  const [pageId, setPageId] = useState("");
  const [weight, setWeight] = useState("");
  const labelOf = (w: number | undefined) => weights.find((o) => o.value === w)?.label ?? "";

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {state.messages.length > 0 && (
        <ol className="flex flex-col gap-3" aria-label="Test conversation">
          {state.messages.map((m, i) => (
            <li key={i} className={m.role === "user" ? "msg msg-visitor" : "msg msg-bot"}>
              <div className="msg-who">
                {m.role === "user" ? "You, as a visitor" : botName}
                {m.role === "assistant" && m.sourceWeight !== undefined && m.sourceWeight !== siteWeight && (
                  <span className="badge badge-warn">Tried: {labelOf(m.sourceWeight)}</span>
                )}
              </div>
              {m.role === "user" ? (
                <div className="whitespace-pre-wrap">{m.content}</div>
              ) : (
                <>
                  <Markdown text={m.content} />
                  {m.images && m.images.length > 0 && (
                    <div className="test-images">
                      {m.images.map((img) => (
                        // eslint-disable-next-line @next/next/no-img-element -- served by the widget's own image route
                        <img key={img.id} src={img.url} alt={img.caption} loading="lazy" />
                      ))}
                    </div>
                  )}
                  {m.sources && m.sources.length > 0 && (
                    <details className="test-sources">
                      <summary>Sources searched ({m.sources.length})</summary>
                      <ol aria-label="Sources">
                        {m.sources.map((s, j) => (
                          <li key={j}>
                            <span className="badge">{s.origin === "website" ? "Website page" : "Knowledge base"}</span>
                            {s.url ? (
                              <a href={s.url} target="_blank" rel="noopener noreferrer">
                                {s.title}
                              </a>
                            ) : (
                              <span>{s.title}</span>
                            )}
                            <span className="test-score" title={`Similarity ${s.score.toFixed(3)}`}>
                              {percent(s.relative)}
                            </span>
                          </li>
                        ))}
                      </ol>
                      <p className="field-hint">
                        The best matches the assistant was given, best first, with each match as a share of the best one.
                      </p>
                    </details>
                  )}
                </>
              )}
            </li>
          ))}
        </ol>
      )}
      {pending && (
        <p role="status" className="text-sm text-ink-muted">
          {botName} is writing…
        </p>
      )}
      <form action={action} className="panel">
        <div className="panel-body form-stack">
          <div className="field-row">
            <div className="field">
              <label htmlFor="test-page">Pretend the visitor is on</label>
              <select id="test-page" name="pageId" value={pageId} onChange={(e) => setPageId(e.target.value)}>
                <option value="">Home page</option>
                {pages.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title || p.url} — {p.url}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="test-weight">Try with answer sources</label>
              <select
                id="test-weight"
                name="sourceWeight"
                value={weight}
                onChange={(e) => setWeight(e.target.value)}
                aria-describedby="test-weight-help"
              >
                <option value="">Your setting ({labelOf(siteWeight)})</option>
                {weights.map((o) => (
                  <option key={o.value} value={String(o.value)}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p id="test-weight-help" className="field-hint">
                For these test replies only; your setting doesn&apos;t change.
              </p>
            </div>
          </div>
          <div className="field">
            <label htmlFor="test-message">{state.messages.length > 0 ? "Reply as the visitor" : "Your message, as a visitor"}</label>
            <textarea
              id="test-message"
              name="message"
              required
              rows={3}
              maxLength={messageMax}
              defaultValue={state.draft ?? ""}
              placeholder="Which shampoo suits colour-treated hair?"
              onKeyDown={sendOnEnter}
              disabled={disabled}
            />
          </div>
          {state.error && (
            <p role="alert" className="notice notice-warn text-sm">
              {state.error}
            </p>
          )}
          <button type="submit" disabled={pending || disabled} className="btn-primary self-start">
            {pending ? "Sending…" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );
}
