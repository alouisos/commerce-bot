// Visitor identity is per visit only: ids live in sessionStorage, never cookies.
// If storage is unavailable (blocked, private mode) values live in memory for the page's life.

const SID = "concierge.sid";
const CID = "concierge.cid";
const TEASED = "concierge.teased";
const CONSENT_ASKED = "concierge.consentAsked";
const REF = "concierge.ref";
const REF_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const REOPEN = "concierge.reopen";
const CLICKED = "concierge.emailClicks";
const EMAIL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TEST = "concierge.test";
const CONSENT_ASKED_CID = "concierge.consentAskedCid";
const TEST_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
/** How long after clicking a link in the chat the next page still reopens it. */
export const REOPEN_MAX_AGE_MS = 120_000;

const memory: {
  sid: string | null;
  cid: string | null;
  teased: boolean;
  consentAsked: boolean;
  ref: string | null;
  clicked: string[];
  reopen: number | null;
  test: string | null;
  consentAskedCid: string | null;
} = {
  reopen: null,
  test: null,
  consentAskedCid: null,
  sid: null,
  cid: null,
  teased: false,
  consentAsked: false,
  ref: null,
  clicked: [],
};

/** undefined means storage threw (use memory); null means storage works and has no value. */
function read(store: Storage, key: string): string | null | undefined {
  if (memoryOnly) return undefined;
  try {
    return store.getItem(key);
  } catch {
    return undefined;
  }
}

// Once a write fails (quota, private mode, blocked site data) memory is the source of truth for the
// page's life, so the sid, cid and suggestion state stay stable. A store that accepts a write but
// doesn't keep it (the fallback used when sessionStorage itself is blocked) counts as failing.
let memoryOnly = false;

function write(store: Storage, key: string, value: string): void {
  try {
    store.setItem(key, value);
    if (store.getItem(key) !== value) memoryOnly = true;
  } catch {
    memoryOnly = true;
  }
}

export function getSession(store: Storage): { sid: string; cid: string | null } {
  const stored = read(store, SID);
  let sid = stored === undefined ? memory.sid : stored;
  if (!sid) {
    sid = crypto.randomUUID();
    write(store, SID, sid);
  }
  memory.sid = sid;
  const cid = read(store, CID);
  return { sid, cid: cid === undefined ? memory.cid : cid };
}

export function setConversationId(store: Storage, cid: string): void {
  memory.cid = cid;
  write(store, CID, cid);
}

export function hasTeased(store: Storage): boolean {
  const v = read(store, TEASED);
  return v === undefined ? memory.teased : v === "1";
}

export function markTeased(store: Storage): void {
  memory.teased = true;
  write(store, TEASED, "1");
}

/** The email offer is made at most once per visit, whatever the answer. */
export function consentAsked(store: Storage): boolean {
  const v = read(store, CONSENT_ASKED);
  return v === undefined ? memory.consentAsked : v === "1";
}

export function markConsentAsked(store: Storage): void {
  memory.consentAsked = true;
  write(store, CONSENT_ASKED, "1");
}

/** Test tab: the conversation the email offer was last answered in (it asks again in a new one). */
export function consentAskedCid(store: Storage): string | null {
  const v = read(store, CONSENT_ASKED_CID);
  return v === undefined ? memory.consentAskedCid : v;
}

export function markConsentAskedCid(store: Storage, cid: string | null): void {
  if (!cid) return;
  memory.consentAskedCid = cid;
  write(store, CONSENT_ASKED_CID, cid);
}

/** The visitor followed a link from the chat: the next page load continues the conversation. */
export function markReopen(store: Storage, now: number = Date.now()): void {
  memory.reopen = now;
  write(store, REOPEN, String(now));
}

/** True once if a chat link was followed within the last two minutes; clears the mark either way. */
export function takeReopen(store: Storage, now: number = Date.now()): boolean {
  const v = read(store, REOPEN);
  const at = v === undefined ? memory.reopen : v === null ? null : Number(v);
  memory.reopen = null;
  try {
    store.removeItem(REOPEN);
  } catch {
    // storage blocked: memory was cleared above
  }
  return at !== null && Number.isFinite(at) && at <= now && now - at <= REOPEN_MAX_AGE_MS;
}

/** The email attribution reference (cc_ref) this visit arrived with, if any. */
export function getRef(store: Storage): string | null {
  const v = read(store, REF);
  const ref = v === undefined ? memory.ref : v;
  return ref && REF_PATTERN.test(ref) ? ref : null;
}

/** Stores a well-formed ref for the visit; anything else is ignored. */
export function setRef(store: Storage, ref: string | null): void {
  if (!ref || !REF_PATTERN.test(ref)) return;
  memory.ref = ref;
  write(store, REF, ref);
}

/**
 * The email (cc_e) this page was opened from, the first time this visit sees it; null for a malformed id or
 * one already reported (a reload or the back button lands on the same URL).
 */
export function firstEmailClick(store: Storage, emailId: string | null): string | null {
  if (!emailId || !EMAIL_ID_PATTERN.test(emailId)) return null;
  const v = read(store, CLICKED);
  const seen = v === undefined ? memory.clicked : (v ?? "").split(",").filter(Boolean);
  if (seen.includes(emailId)) return null;
  const next = [...seen, emailId].slice(-10);
  memory.clicked = next;
  write(store, CLICKED, next.join(","));
  return emailId;
}

/**
 * The owner's test key for this tab, if one was stored. Only a sign of intent: test mode is on only
 * when the server confirms the key (config.testMode).
 */
export function getTestKey(store: Storage): string | null {
  const v = read(store, TEST);
  const key = v === undefined ? memory.test : v;
  return key && TEST_PATTERN.test(key) ? key : null;
}

export function setTestKey(store: Storage, key: string): void {
  if (!TEST_PATTERN.test(key)) return;
  memory.test = key;
  write(store, TEST, key);
}

export function clearTestKey(store: Storage): void {
  memory.test = null;
  try {
    store.removeItem(TEST);
  } catch {
    // storage blocked: memory was cleared above
  }
}

// Suggestion state for the visit: survives page loads so the cap and the silence hold.
const PROMPTS = "concierge.prompts";

export type PromptState = {
  shown: number;
  lastShownAt: number | null;
  silenced: boolean;
  requestedPages: string[];
  /** The visitor sent at least one chat message this visit. */
  chatted: boolean;
  /** Pages where the visitor sent a chat message (newest last, at most CHAT_PAGES_MAX). */
  chatPages: string[];
  /** When the panel was last closed after chatting; null while it hasn't been since the last message. */
  chatClosedAt: number | null;
  /** Suggestions shown since the visitor chatted. */
  postChatShown: number;
};

const CHAT_PAGES_MAX = 20;

const empty = (): PromptState => ({
  shown: 0,
  lastShownAt: null,
  silenced: false,
  requestedPages: [],
  chatted: false,
  chatPages: [],
  chatClosedAt: null,
  postChatShown: 0,
});
let promptMemory: PromptState = empty();

const copy = (s: PromptState): PromptState => ({ ...s, requestedPages: [...s.requestedPages], chatPages: [...s.chatPages] });
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((p): p is string => typeof p === "string") : []);

export function getPromptState(store: Storage): PromptState {
  const raw = read(store, PROMPTS);
  if (raw === undefined) return copy(promptMemory);
  if (raw === null) return empty();
  try {
    const v = JSON.parse(raw) as Partial<PromptState>;
    const state: PromptState = {
      shown: typeof v.shown === "number" ? v.shown : 0,
      lastShownAt: typeof v.lastShownAt === "number" ? v.lastShownAt : null,
      silenced: v.silenced === true,
      requestedPages: strings(v.requestedPages),
      chatted: v.chatted === true,
      chatPages: strings(v.chatPages),
      chatClosedAt: typeof v.chatClosedAt === "number" ? v.chatClosedAt : null,
      postChatShown: typeof v.postChatShown === "number" ? v.postChatShown : 0,
    };
    // Kept in memory too, so a later failing write can't forget a dismissal read from storage.
    promptMemory = state;
    return copy(state);
  } catch {
    return empty();
  }
}

export function updatePromptState(store: Storage, patch: Partial<PromptState>): PromptState {
  const next = { ...getPromptState(store), ...patch };
  next.requestedPages = next.requestedPages.slice(-50);
  next.chatPages = next.chatPages.slice(-CHAT_PAGES_MAX);
  promptMemory = next;
  write(store, PROMPTS, JSON.stringify(next));
  return next;
}
