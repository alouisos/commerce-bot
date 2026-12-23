import type {
  BookingRequest,
  ChatEvent,
  ChatRequest,
  LeadRequest,
  OrderRequest,
  PromptEventRequest,
  PromptOffer,
  PromptRequest,
  StoredMessage,
  SubscribeRequest,
  WidgetConfig,
} from "../../src/shared/widget-protocol";
import { parseSSE } from "./sse";

function url(apiBase: string, path: string, params: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  return `${apiBase}/api/widget/${path}?${q.toString()}`;
}

export async function fetchConfig(
  apiBase: string,
  key: string,
  lang: string | null,
  test: string | null = null,
): Promise<WidgetConfig> {
  const res = await fetch(url(apiBase, "config", { key, lang, test }));
  if (!res.ok) throw new Error(`config ${res.status}`);
  return (await res.json()) as WidgetConfig;
}

export async function fetchConversation(
  apiBase: string,
  key: string,
  sid: string,
  cid: string,
): Promise<StoredMessage[]> {
  const res = await fetch(url(apiBase, "conversation", { key, sid, cid }));
  if (!res.ok) throw new Error(`conversation ${res.status}`);
  const body = (await res.json()) as { messages: StoredMessage[] };
  return body.messages;
}

/** Throws on a non-200 response or network failure; the caller treats that as a fallback. */
export async function* sendChat(apiBase: string, req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatEvent> {
  const res = await fetch(url(apiBase, "chat", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    signal,
  });
  if (res.status !== 200 || !res.body) throw new Error(`chat ${res.status}`);
  yield* parseSSE(res.body);
}

export async function sendLead(apiBase: string, req: LeadRequest): Promise<void> {
  const res = await fetch(url(apiBase, "lead", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`lead ${res.status}`);
}

/** Throws on a non-2xx response or network failure. */
export async function sendBooking(apiBase: string, req: BookingRequest): Promise<void> {
  const res = await fetch(url(apiBase, "booking", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`booking ${res.status}`);
}

export async function sendSubscribe(apiBase: string, req: SubscribeRequest): Promise<void> {
  const res = await fetch(url(apiBase, "subscribe", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
  });
  if (!res.ok) throw new Error(`subscribe ${res.status}`);
}

/** A suggestion for this page, or null (none, or any failure: suggestions are optional). */
export async function fetchPrompt(apiBase: string, req: PromptRequest): Promise<PromptOffer | null> {
  try {
    const res = await fetch(url(apiBase, "prompt", { key: req.key }), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req),
    });
    if (res.status !== 200) return null;
    const body = (await res.json()) as PromptOffer;
    return typeof body?.id === "string" && typeof body.text === "string" && typeof body.question === "string"
      ? body
      : null;
  } catch {
    return null;
  }
}

/** Fire and forget; `keepalive` lets a dismissal be reported while the page unloads. */
export function sendPromptEvent(apiBase: string, req: PromptEventRequest): void {
  fetch(url(apiBase, "prompt-event", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    keepalive: true,
  }).catch(() => {});
}

/** Fire and forget; `keepalive` lets it finish if the visitor leaves the page at once. */
export function sendOrder(apiBase: string, req: OrderRequest): void {
  fetch(url(apiBase, "order", { key: req.key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    keepalive: true,
  }).catch(() => {});
}

/** The visit came from a link in one of the shop's emails. Fire and forget. */
export function sendEmailClick(apiBase: string, key: string, req: { email: string; ref: string }): void {
  fetch(url(apiBase, "email-click", { key }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(req),
    keepalive: true,
  }).catch(() => {});
}
