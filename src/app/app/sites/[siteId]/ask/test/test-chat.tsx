"use client";

import { useState, useTransition, type FormEvent, type KeyboardEvent } from "react";
import { Markdown } from "@/components/Markdown";
import { testChatAction, type TestMessage } from "./actions";

/** Enter sends; Shift+Enter makes a new line. */
function sendOnEnter(e: KeyboardEvent<HTMLTextAreaElement>) {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  e.currentTarget.form?.requestSubmit();
}

const percent = (n: number) => `${Math.round(n * 100)}%`;

/** Micro-USD as dollars: four decimals below a cent, so cheap replies don't all read $0.00. */
const dollars = (micros: number) => `$${(micros / 1e6).toFixed(micros < 10_000 ? 4 : 3)}`;

/**
 * Exactly the text the assistant was given, as plain text (it is crawled or uploaded content, never markup),
 * behind a native disclosure that is closed until asked for.
 */
function Passage({ text, truncated, label }: { text: string; truncated: boolean; label: string }) {
  return (
    <details className="passage">
      <summary>
        <span className="passage-show">Show passage</span>
        <span className="passage-hide">Hide passage</span>
        <span className="sr-only"> from {label}</span>
      </summary>
      <pre className="passage-text" tabIndex={0} aria-label={`Passage from ${label}`}>
        {text}
      </pre>
      {truncated && <p className="field-hint">…truncated: the assistant was given more than is shown here.</p>}
    </details>
  );
}

/** What a reply was written from: each source with its passage, then the page the visitor was on. */
export function ReplySources({ reply }: { reply: TestMessage }) {
  const sources = reply.sources ?? [];
  const count = sources.length + (reply.page ? 1 : 0);
  if (count === 0) return null;
  return (
    <details className="test-sources">
      <summary>What the assistant was given ({count})</summary>
      <ol aria-label="Sources">
        {sources.map((s, j) => (
          <li key={j}>
            <div className="test-source-row">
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
            </div>
            {s.imageCaption !== undefined && <p className="field-hint">Image caption it saw: {s.imageCaption}</p>}
            <Passage text={s.passage} truncated={s.truncated} label={s.title} />
          </li>
        ))}
        {reply.page && (
          <li>
            <div className="test-source-row">
              <span className="badge">Current page</span>
              <a href={reply.page.url} target="_blank" rel="noopener noreferrer">
                {reply.page.title || reply.page.url}
              </a>
            </div>
            <Passage text={reply.page.passage} truncated={reply.page.truncated} label="the current page" />
          </li>
        )}
      </ol>
      <p className="field-hint">
        Knowledge matches best first, each as a share of the best one, then the page the visitor was pretended to be
        on. Each passage is the exact text the assistant received.
      </p>
    </details>
  );
}

export function TestChat({
  siteId,
  botName,
  pages,
  weights,
  siteWeight,
  styles,
  siteStyle,
  models,
  siteModel,
  messageMax,
  disabled = false,
}: {
  siteId: string;
  botName: string;
  pages: { id: string; title: string; url: string }[];
  weights: { value: number; label: string }[];
  siteWeight: number;
  styles: { value: string; label: string }[];
  siteStyle: string;
  models: { value: string; label: string }[];
  /** The model the site's chat uses now. */
  siteModel: string;
  messageMax: number;
  disabled?: boolean;
}) {
  // The thread lives only here. Each message sends the earlier turns as text; sources and passages stay here.
  const [messages, setMessages] = useState<TestMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [pageId, setPageId] = useState("");
  const [weight, setWeight] = useState("");
  const [style, setStyle] = useState("");
  const [model, setModel] = useState("");
  const labelOf = (w: number | undefined) => weights.find((o) => o.value === w)?.label ?? "";
  const styleLabelOf = (s: string | undefined) => styles.find((o) => o.value === s)?.label ?? "";
  const modelLabelOf = (m: string | undefined) => models.find((o) => o.value === m)?.label ?? m ?? "";

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    ask(draft.trim());
  }

  /** Sends one message as the visitor: what they typed, or a follow-up button they tapped. */
  function ask(message: string) {
    if (!message || pending || disabled) return;
    startTransition(async () => {
      const out = await testChatAction(siteId, {
        message,
        history: messages.map((m) => ({ role: m.role, content: m.content })),
        pageId: pageId || null,
        sourceWeight: weight === "" ? null : Number(weight),
        answerStyle: style || null,
        model: model || null,
      });
      if ("error" in out) {
        setError(out.error);
        return;
      }
      setError(null);
      setDraft("");
      setMessages((ms) => [...ms, { role: "user", content: message }, out.reply]);
    });
  }

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      {messages.length > 0 && (
        <ol className="flex flex-col gap-3" aria-label="Test conversation">
          {messages.map((m, i) => (
            <li key={i} className={m.role === "user" ? "msg msg-visitor" : "msg msg-bot"}>
              <div className="msg-who">
                {m.role === "user" ? "You, as a visitor" : botName}
                {m.role === "assistant" && m.sourceWeight !== undefined && m.sourceWeight !== siteWeight && (
                  <span className="badge badge-warn">Tried: {labelOf(m.sourceWeight)}</span>
                )}
                {m.role === "assistant" && m.answerStyle !== undefined && m.answerStyle !== siteStyle && (
                  <span className="badge badge-warn">Tried: {styleLabelOf(m.answerStyle)}</span>
                )}
                {m.role === "assistant" && m.model !== undefined && m.model !== siteModel && (
                  <span className="badge badge-warn">Tried: {modelLabelOf(m.model)}</span>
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
                  {i === messages.length - 1 && m.followUps && m.followUps.length > 0 && (
                    <div className="follow-ups" role="group" aria-label="Follow-up questions a visitor would see">
                      {m.followUps.map((q) => (
                        <button key={q} type="button" className="follow-up" disabled={pending || disabled} onClick={() => ask(q)}>
                          {q}
                        </button>
                      ))}
                    </div>
                  )}
                  <ReplySources reply={m} />
                  {m.model !== undefined && m.costMicros !== undefined && (
                    <p className="field-hint">
                      {modelLabelOf(m.model)} · this reply cost {dollars(m.costMicros)}
                    </p>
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
      <form onSubmit={submit} className="panel">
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
            <div className="field">
              <label htmlFor="test-style">Try with answer style</label>
              <select
                id="test-style"
                name="answerStyle"
                value={style}
                onChange={(e) => setStyle(e.target.value)}
                aria-describedby="test-style-help"
              >
                <option value="">Your setting ({styleLabelOf(siteStyle)})</option>
                {styles.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p id="test-style-help" className="field-hint">
                For these test replies only; your setting doesn&apos;t change.
              </p>
            </div>
            <div className="field">
              <label htmlFor="test-model">Try with model</label>
              <select
                id="test-model"
                name="model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                aria-describedby="test-model-help"
              >
                <option value="">Your setting ({modelLabelOf(siteModel)})</option>
                {models.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p id="test-model-help" className="field-hint">
                Ask the same question with each model and compare the answers and their cost.
              </p>
            </div>
          </div>
          <div className="field">
            <label htmlFor="test-message">{messages.length > 0 ? "Reply as the visitor" : "Your message, as a visitor"}</label>
            <textarea
              id="test-message"
              name="message"
              required
              rows={3}
              maxLength={messageMax}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Which shampoo suits colour-treated hair?"
              onKeyDown={sendOnEnter}
              disabled={disabled}
            />
          </div>
          {error && (
            <p role="alert" className="notice notice-warn text-sm">
              {error}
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
