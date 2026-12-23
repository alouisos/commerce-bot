/** @jsxImportSource preact */
import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import type { StoredMessage, WidgetConfig } from "../../../src/shared/widget-protocol";
import { fetchConversation, sendBooking, sendChat, sendLead, sendSubscribe } from "../api";
import { onColor } from "../color";
import { consentReplies } from "../consent-timing";
import { collectPageContext } from "../page-context";
import { usePrompts, withTest } from "../prompts";
import {
  clearTestKey,
  consentAsked,
  consentAskedCid,
  getRef,
  getSession,
  getTestKey,
  hasTeased,
  markConsentAsked,
  markConsentAskedCid,
  markReopen,
  markTeased,
  setConversationId,
  takeReopen,
} from "../session";
import type { VisitTracker } from "../visit";
import { Launcher } from "./Launcher";
import { Panel, type UiMessage } from "./Panel";
import { usePresence } from "./presence";
import { Prompt } from "./Prompt";
import { type Sheet, useNarrow, useVisualViewport } from "./sheet";
import { Teaser } from "./Teaser";

export type ConciergeApi = { open(): void; close(): void };

/** The one bubble next to the launcher at a time. */
type Bubble = { kind: "greeting" } | { kind: "prompt"; text: string };

/** Scrolling the page this far with the half-height sheet up shrinks it to the bar. */
const SHEET_SCROLL_PX = 48;

const TEASER_DELAY_MS = 1500;
let localId = 0;
const nextId = () => `local-${++localId}`;

function fromStored(m: StoredMessage): UiMessage {
  return { id: m.id, role: m.role, content: m.content, images: m.images, followUps: m.followUps };
}

export function App({
  config,
  apiBase,
  siteKey,
  store,
  register,
  tracker,
  reload = () => window.location.reload(),
}: {
  config: WidgetConfig;
  apiBase: string;
  siteKey: string;
  store: Storage;
  register?: (api: ConciergeApi) => void;
  /** Behaviour for intent and suggestions; without it there are no suggestions. */
  tracker?: VisitTracker;
  /** Reloads the page (leaving test mode). */
  reload?: () => void;
}) {
  const { strings } = config;
  // The owner's test tab: only when the server confirmed the key this tab stored.
  const [testKey] = useState(() => (config.testMode === true ? getTestKey(store) : null));
  const testMode = testKey !== null;
  const forcedFallback = config.mode === "fallback";
  const [open, setOpen] = useState(false);
  const [teaser, setTeaser] = useState(false);
  // Phones: the chat is a bottom sheet, and the page stays usable above it unless it is full-screen.
  const narrow = useNarrow();
  const [sheetState, setSheetState] = useState<Sheet>("peek");
  // A height the visitor dragged the half sheet to; null is the standard half. Any other change of height
  // (a tap, typing, scrolling the page, opening) goes back to the standard heights.
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);
  const setSheet = useCallback((s: Sheet, heightPx?: number) => {
    setSheetState(s);
    setSheetHeight(s === "peek" && heightPx !== undefined ? heightPx : null);
  }, []);
  const sheet = narrow ? sheetState : null;
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [pending, setPending] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [fallback, setFallback] = useState(forcedFallback);
  // "open" while offered, "thanks" after yes, "closed" when asked before this visit or after no.
  // A test tab asks once in every conversation (not again on later pages of one it was answered in).
  const [consent, setConsent] = useState<"open" | "thanks" | "closed">(() => {
    if (!testMode) return consentAsked(store) ? "closed" : "open";
    const asked = consentAskedCid(store);
    return asked !== null && asked === getSession(store).cid ? "closed" : "open";
  });
  const launcherRef = useRef<HTMLButtonElement>(null);
  const cidRef = useRef<string | null>(null);
  const restoredRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  // In a test tab the greeting doesn't hold suggestions back: a suggestion takes its place.
  // The chat holds them back while open, even as the bar on a phone: one thing at a time.
  // Booking mode has no suggestions: without a tracker the prompt loop never runs.
  const bookingMode = config.booking !== null && config.booking !== undefined;
  const prompts = usePrompts({
    tracker: bookingMode ? undefined : tracker,
    config,
    apiBase,
    siteKey,
    store,
    busy: open || (teaser && !testMode),
    testKey,
  });
  const { silence, chatSent, chatClosed, arrivedClosed } = prompts;

  // Opening the chat doesn't silence suggestions; after a chat only a narrow door stays open (prompt-rules).
  const openPanel = useCallback(() => {
    setTeaser(false);
    setSheet("peek");
    setOpen(true);
  }, [setSheet]);
  const closePanel = useCallback(() => {
    chatClosed();
    setOpen(false);
    launcherRef.current?.focus();
  }, [chatClosed]);

  useEffect(() => {
    register?.({ open: openPanel, close: closePanel });
  }, [register, openPanel, closePanel]);

  useEffect(() => () => abortRef.current?.abort(), []);

  // Arriving from a link in the chat: carry the conversation on. Wide screens reopen the panel; phones reopen
  // it as the bar at the bottom, so the new page is in view and one tap brings the chat back up.
  // Any other arrival has the panel closed, which after a chat counts as closing it at page start; a panel
  // that reopens here counts as closed only once the visitor closes it.
  useEffect(() => {
    if (takeReopen(store)) {
      openPanel();
      if (narrow) setSheet("mini");
      return;
    }
    arrivedClosed();
    // Runs once per page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Teaser: once per session (on every page load in a test tab), 1.5 s after load.
  useEffect(() => {
    if (bookingMode) return;
    if (!testMode && hasTeased(store)) return;
    const t = setTimeout(() => {
      markTeased(store);
      setTeaser(true);
    }, TEASER_DELAY_MS);
    return () => clearTimeout(t);
  }, [store, testMode, bookingMode]);

  useEffect(() => {
    if (testMode && prompts.offer) setTeaser(false);
  }, [testMode, prompts.offer]);

  // The half-height sheet (or one dragged to a height in between) gives way to the page: scrolling it shrinks
  // the chat to the bar.
  useEffect(() => {
    if (!open || sheet !== "peek") return;
    const start = window.scrollY;
    const onScroll = () => {
      if (Math.abs(window.scrollY - start) > SHEET_SCROLL_PX) setSheet("mini");
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [open, sheet, sheetHeight, setSheet]);

  const viewport = useVisualViewport(open && narrow);
  // A dragged height never goes past the visible area (the keyboard, a turned phone).
  const sheetPx =
    sheet === "peek" && sheetHeight !== null
      ? Math.round(Math.min(sheetHeight, viewport?.height ?? window.innerHeight))
      : null;

  // Full-screen sheet: lock host page scroll while it covers the page.
  useEffect(() => {
    if (!open || sheet !== "full") return;
    const el = document.documentElement;
    const previous = el.style.overflow;
    el.style.overflow = "hidden";
    return () => {
      el.style.overflow = previous;
    };
  }, [open, sheet]);

  // Opening: restore the stored conversation (navigation restore) or show the fallback notice.
  useEffect(() => {
    if (!open || restoredRef.current) return;
    restoredRef.current = true;
    const { sid, cid } = getSession(store);
    cidRef.current = cid;
    if (bookingMode) return;
    if (forcedFallback) {
      setMessages([{ id: nextId(), role: "bot", content: strings.fallback, images: [] }]);
      return;
    }
    if (!cid) return;
    let cancelled = false;
    fetchConversation(apiBase, siteKey, sid, cid)
      .then((stored) => {
        if (cancelled) return;
        setMessages((current) => [...stored.map(fromStored), ...current]);
        if (stored.some((m) => m.kind === "fallback")) setFallback(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, store, apiBase, siteKey, forcedFallback, strings.fallback, bookingMode]);

  const send = useCallback(
    async (text: string, promptId: string | null = null) => {
      const { sid, cid } = getSession(store);
      cidRef.current = cid;
      chatSent();
      setMessages((m) => [...m, { id: nextId(), role: "visitor", content: text, images: [] }]);
      setStreaming(true);
      setPending("");
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let acc = "";
      let outcome: "done" | "fallback" | null = null;
      let images: UiMessage["images"] = [];
      let followUps: string[] = [];
      try {
        const req = {
          key: siteKey,
          sid,
          cid,
          message: text,
          page: collectPageContext(document, window),
          visit: tracker?.summary() ?? null,
          promptId,
          ref: getRef(store),
          ...withTest(testKey),
        };
        for await (const ev of sendChat(apiBase, req, ctrl.signal)) {
          if (ev.type === "start") {
            // The cid is stored only here. A navigation before `start` arrives cannot be restored;
            // the server sends `start` before retrieval and the model, so that window is network latency only.
            cidRef.current = ev.cid;
            setConversationId(store, ev.cid);
          } else if (ev.type === "delta") {
            acc += ev.text;
            setPending(acc);
          } else if (ev.type === "done") {
            outcome = "done";
            images = ev.images;
            // Only strings, at most three: a reply's buttons never come from anywhere else.
            followUps = Array.isArray(ev.followUps)
              ? ev.followUps.filter((q): q is string => typeof q === "string" && q.trim() !== "").slice(0, 3)
              : [];
          } else if (ev.type === "fallback") {
            cidRef.current = ev.cid;
            setConversationId(store, ev.cid);
            outcome = "fallback";
          }
        }
      } catch {
        // network failure or non-200: handled as a fallback below
        if (ctrl.signal.aborted) return;
      }
      setPending("");
      setStreaming(false);
      if (outcome === "done") {
        setMessages((m) => [...m, { id: nextId(), role: "bot", content: acc, images, followUps }]);
      } else {
        setMessages((m) => [...m, { id: nextId(), role: "bot", content: strings.fallback, images: [] }]);
        setFallback(true);
      }
    },
    [apiBase, siteKey, store, strings.fallback, tracker, testKey, chatSent],
  );

  const tapPrompt = useCallback(() => {
    const o = prompts.tap();
    if (!o) return;
    openPanel();
    void send(o.question, o.id);
  }, [prompts, openPanel, send]);

  const lead = useCallback(
    async (email: string, message: string) => {
      const { sid } = getSession(store);
      await sendLead(apiBase, { key: siteKey, sid, cid: cidRef.current, email, message });
    },
    [apiBase, siteKey, store],
  );

  // The greeting is not in `messages`, so every bot message here is a reply to the visitor.
  const botReplies = messages.filter((m) => m.role === "bot").length;
  // Read at decision time; null when there is no tracker (tracking not allowed).
  const intent = tracker?.summary().intent ?? null;
  // A test tab asks after the first reply; it still needs a site that can send email.
  const offerConsent =
    !bookingMode && config.emailCapture && !fallback && consent !== "closed" && botReplies >= (testMode ? 1 : consentReplies(intent));
  const consentYes = useCallback(
    async (email: string) => {
      markConsentAsked(store);
      if (testMode) markConsentAskedCid(store, cidRef.current);
      const { sid } = getSession(store);
      try {
        await sendSubscribe(apiBase, {
          key: siteKey,
          sid,
          cid: cidRef.current,
          email,
          language: config.language,
          ...withTest(testKey),
        });
        setConsent("thanks");
      } catch {
        // A missed email is fine; the offer just goes away.
        setConsent("closed");
      }
    },
    [apiBase, siteKey, store, config.language, testKey, testMode],
  );
  // "No" is an explicit no: it also ends suggestions for the visit (not in a test tab).
  const consentNo = useCallback(() => {
    markConsentAsked(store);
    if (testMode) markConsentAskedCid(store, cidRef.current);
    silence();
    setConsent("closed");
  }, [store, testMode, silence]);

  const book = useCallback(
    async (v: { name: string; email: string; phone: string; bestTime: string }) => {
      const { sid } = getSession(store);
      // The language of the form's copy (Greek or English), so the confirmation email matches what they read.
      const language = config.language === "el" ? "el" : "en";
      await sendBooking(apiBase, { key: siteKey, sid, ...v, language, ...withTest(testKey) });
    },
    [apiBase, siteKey, store, config.language, testKey],
  );

  const exitTest = useCallback(() => {
    clearTestKey(store);
    reload();
  }, [store, reload]);

  // At most one bubble, in this order; each animates in and out (presence.ts).
  const bubble: Bubble | null = open || bookingMode
    ? null
    : teaser
      ? { kind: "greeting" }
      : prompts.offer
        ? { kind: "prompt", text: prompts.offer.text }
        : null;
  const { shown: bubbleShown, leaving: bubbleLeaving } = usePresence(bubble);
  const panel = usePresence(open ? true : null);
  const dismissTeaser = useCallback(() => setTeaser(false), []);
  // With a suggestion showing, the launcher does what tapping the suggestion does: it opens the chat with the
  // suggestion's question asked. Otherwise (the greeting, nothing) it just opens or closes the chat.
  const onLauncher = () => {
    if (open) closePanel();
    else if (bubble?.kind === "prompt" && prompts.offer) tapPrompt();
    else openPanel();
  };

  return (
    <div
      class={`cc ${config.corner === "bottom-left" ? "left" : "right"}${bubble ? " has-bubble" : ""}${
        open && narrow ? " sheet-open" : ""
      }`}
      style={{
        "--accent": config.accentColor,
        "--on-accent": onColor(config.accentColor),
        ...(viewport ? { "--cc-kb": `${viewport.kb}px`, "--cc-vv-h": `${viewport.height}px` } : {}),
      }}
    >
      {bubbleShown?.kind === "greeting" && (
        <Teaser
          key="greeting"
          leaving={bubbleLeaving}
          message={config.greeting.message}
          imageUrl={null}
          closeLabel={strings.close}
          onOpen={openPanel}
          onDismiss={dismissTeaser}
          onClose={() => {
            silence();
            setTeaser(false);
          }}
        />
      )}
      {bubbleShown?.kind === "prompt" && (
        <Prompt
          key="prompt"
          leaving={bubbleLeaving}
          text={bubbleShown.text}
          dismissLabel={strings.dismissPrompt}
          onTap={tapPrompt}
          onDismiss={prompts.dismiss}
        />
      )}
      {panel.shown && (
        <Panel
          leaving={panel.leaving}
          sheet={sheet}
          sheetHeight={sheetPx}
          onSheet={setSheet}
          config={config}
          apiBase={apiBase}
          messages={messages}
          pending={pending}
          streaming={streaming}
          fallback={fallback}
          onSend={(text) => void send(text)}
          onLead={lead}
          onFollowLink={() => markReopen(store)}
          onClose={closePanel}
          onExitTest={testMode ? exitTest : null}
          onBooking={config.booking ? book : null}
          consent={offerConsent ? { done: consent === "thanks", onYes: consentYes, onNo: consentNo } : null}
        />
      )}
      <Launcher
        label={strings.open}
        expanded={open}
        onClick={onLauncher}
        buttonRef={launcherRef}
        iconUrl={config.iconUrl}
      />
    </div>
  );
}
