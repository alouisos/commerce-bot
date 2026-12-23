/** @jsxImportSource preact */
import type { RefObject } from "preact";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { LIMITS, type WidgetConfig, type WidgetImage } from "../../../src/shared/widget-protocol";
import { renderMessage } from "../render";
import { BookingForm, type BookingValues } from "./BookingForm";
import { ConsentCard } from "./ConsentCard";
import { FallbackForm } from "./FallbackForm";
import { growSheet, previewText, shrinkSheet, type Sheet } from "./sheet";

export type UiMessage = {
  id: string;
  role: "visitor" | "bot";
  content: string;
  images: WidgetImage[];
  /** Bot replies: questions the visitor might ask next, offered as buttons while this is the latest reply. */
  followUps?: string[];
};

/** A drag shorter than this is a tap. */
const DRAG_START = 6;
/** Let go this close to the bar's height or to the top of the screen, the sheet snaps there; in between it stays. */
const DRAG_SNAP = 48;
const MINI_HEIGHT = 64;
/** Further than this from the bottom of the conversation, the "latest message" button shows. */
const AWAY_PX = 80;
/** Space kept above the visitor's message when it is scrolled to the top. */
const TOP_GAP_PX = 14;

const FOCUSABLE = 'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Body({ text, images, apiBase }: { text: string; images: WidgetImage[]; apiBase: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) el.replaceChildren(renderMessage(el.ownerDocument, text, images, apiBase));
  }, [text, images, apiBase]);
  return <div ref={ref} />;
}

export function Panel({
  config,
  apiBase,
  messages,
  pending,
  streaming,
  fallback,
  onSend,
  onLead,
  onFollowLink,
  onClose,
  onExitTest,
  onBooking,
  consent,
  leaving = false,
  sheet = null,
  sheetHeight = null,
  onSheet,
}: {
  config: WidgetConfig;
  apiBase: string;
  messages: UiMessage[];
  /** Text of the reply being streamed. Kept outside the live region so only completed replies are announced. */
  pending: string;
  streaming: boolean;
  fallback: boolean;
  onSend: (text: string) => void;
  onLead: (email: string, message: string) => Promise<void>;
  /** A link to the shop's own site was followed from the chat. */
  onFollowLink?: () => void;
  onClose: () => void;
  /** Set in the owner's test tab: shows the TEST MODE tag and an Exit button. */
  onExitTest?: (() => void) | null;
  /** Booking mode: sends the appointment request (the panel shows the form instead of the chat). */
  onBooking?: ((v: BookingValues) => Promise<void>) | null;
  /** The email offer, when it should be shown. */
  consent?: { done: boolean; onYes: (email: string) => Promise<void>; onNo: () => void } | null;
  /** Closed and playing its exit animation: hidden from assistive tech and not interactive. */
  leaving?: boolean;
  /** Phones: the bottom sheet's height; null for the floating panel. */
  sheet?: Sheet | null;
  /** Phones: a height in px the visitor dragged the sheet to (shown as "peek"); null for the standard heights. */
  sheetHeight?: number | null;
  /** A new height; `heightPx` only when the visitor let go of a drag between the bar and the top. */
  onSheet?: (s: Sheet, heightPx?: number) => void;
}) {
  const { strings } = config;
  const panelRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const shownCountRef = useRef(0);
  const [draft, setDraft] = useState("");
  // `last`: the height the sheet followed the finger to.
  const dragRef = useRef<{ y: number; h: number; last: number; moved: boolean } | null>(null);
  const draggedRef = useRef(false);
  // Only the full-screen sheet (and the floating panel) is modal: otherwise the page stays usable around it.
  const modal = sheet === null || sheet === "full";
  const isSheet = sheet !== null;
  // Follow-up buttons belong to the latest reply only, and go away as soon as the visitor sends anything.
  const latest = messages[messages.length - 1];
  const followUps = !streaming && !fallback && latest?.role === "bot" ? (latest.followUps ?? []) : [];

  // On opening, and again when reopened during the exit animation. A sheet takes focus itself rather than the
  // message box, which would bring up the phone's keyboard and cover the page.
  useEffect(() => {
    if (leaving) return;
    if (isSheet) {
      panelRef.current?.focus();
      return;
    }
    const el =
      textareaRef.current ?? panelRef.current?.querySelector<HTMLElement>(".booking input") ?? panelRef.current?.querySelector<HTMLElement>(FOCUSABLE);
    el?.focus();
    // Focus moves on opening only, not when the sheet changes height.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);

  const checkAway = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setAway(el.scrollHeight - el.scrollTop - el.clientHeight > AWAY_PX);
  }, []);

  // The view moves only when messages are added, never while a reply streams in, so a reply can be read from
  // its first line as it arrives. Opening (or a restored conversation) shows the end; the visitor's new
  // message goes to the top, leaving the space below for the reply.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const before = shownCountRef.current;
    shownCountRef.current = messages.length;
    if (!el || messages.length <= before) return;
    const last = messages[messages.length - 1];
    if (before === 0) {
      el.scrollTop = el.scrollHeight;
    } else if (last.role === "visitor") {
      const node = el.querySelector<HTMLElement>(".messages > .msg:last-child");
      if (node) el.scrollTop = Math.max(0, node.offsetTop - TOP_GAP_PX);
    }
    checkAway();
  }, [messages, checkAway]);

  // New text below can take the newest line out of view: the button shows when it does.
  useLayoutEffect(() => {
    checkAway();
  }, [pending, streaming, checkAway]);

  function scrollToLatest() {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    else el.scrollTop = el.scrollHeight;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== "Tab" || !modal) return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (!items.length) return;
    const root = panel.getRootNode() as Document | ShadowRoot;
    const active = root.activeElement;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (active === first || !panel.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }

  /** The tallest the sheet can be: the visible area, above the keyboard. */
  function maxHeight(panel: HTMLElement, fallback: number): number {
    const win = panel.ownerDocument.defaultView;
    return win?.visualViewport?.height ?? win?.innerHeight ?? fallback;
  }
  // Dragging the handle or the header resizes the sheet, and it stays where it is let go: near the bar it
  // becomes the bar, near the top the whole screen.
  function onPointerDown(e: PointerEvent) {
    const panel = panelRef.current;
    if (!sheet || !panel || e.button > 0) return;
    if ((e.target as Element | null)?.closest?.("button:not(.grabber), a")) return;
    // A drag whose click never came (touch) doesn't swallow this one.
    draggedRef.current = false;
    const h = panel.getBoundingClientRect().height;
    dragRef.current = { y: e.clientY, h, last: h, moved: false };
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
  }
  function onPointerMove(e: PointerEvent) {
    const d = dragRef.current;
    const panel = panelRef.current;
    if (!d || !panel) return;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dy) < DRAG_START) return;
    d.moved = true;
    panel.style.transition = "none";
    d.last = Math.round(Math.min(maxHeight(panel, d.h), Math.max(MINI_HEIGHT, d.h - dy)));
    panel.style.height = `${d.last}px`;
  }
  function onPointerUp() {
    const d = dragRef.current;
    const panel = panelRef.current;
    dragRef.current = null;
    if (!d || !panel || !sheet || !d.moved) return;
    // The click that follows a drag is not a tap.
    draggedRef.current = true;
    const max = maxHeight(panel, d.h);
    const h = Math.min(max, d.last);
    const next: Sheet = h - MINI_HEIGHT <= DRAG_SNAP ? "mini" : max - h <= DRAG_SNAP ? "full" : "peek";
    // Put the panel where it will render (the standard heights come from the stylesheet), so the inline
    // height left by the drag always matches what is rendered.
    panel.style.transition = "";
    panel.style.height = next === "peek" ? `${h}px` : "";
    onSheet?.(next, next === "peek" ? h : undefined);
  }
  /** A tap on the handle or the header (or Enter/Space on the handle): the sheet goes to the standard half. */
  function onSheetTap(e: MouseEvent) {
    if (!sheet) return;
    if (draggedRef.current) {
      draggedRef.current = false;
      return;
    }
    const target = e.target as Element | null;
    if (target?.closest?.("button:not(.grabber), a")) return;
    onSheet?.("peek");
  }
  /** Arrow keys on the handle grow or shrink the sheet one height. */
  function onGrabberKey(e: KeyboardEvent) {
    if (!sheet || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    onSheet?.(e.key === "ArrowUp" ? growSheet(sheet) : shrinkSheet(sheet));
  }

  const lastBot = [...messages].reverse().find((m) => m.role === "bot");
  const preview = previewText(pending || lastBot?.content || "") || strings.continueChat;

  function submit() {
    const text = draft.trim();
    if (!text || streaming) return;
    setDraft("");
    onSend(text);
  }

  const bookingMode = Boolean(config.booking && onBooking);
  const bookingBody =
    config.booking && onBooking ? (
      <div
        class="scroll-wrap"
        onFocusIn={() => {
          // Typing on a phone brings up the keyboard: give the form the whole screen.
          if (sheet && sheet !== "full") onSheet?.("full");
        }}
      >
        <div class="scroll">
          <BookingForm booking={config.booking} intro={config.greeting.message} onSubmit={onBooking} />
        </div>
      </div>
    ) : null;

  return (
    <div
      class={`panel${isSheet ? " sheet" : ""}${leaving ? " leaving" : ""}`}
      data-sheet={sheet ?? undefined}
      style={isSheet && sheetHeight !== null ? { height: `${sheetHeight}px` } : undefined}
      aria-hidden={leaving ? "true" : undefined}
      inert={leaving}
      role="dialog"
      aria-modal={modal ? "true" : "false"}
      aria-labelledby="cc-title"
      tabIndex={isSheet ? -1 : undefined}
      ref={panelRef as RefObject<HTMLDivElement>}
      onKeyDown={onKeyDown}
    >
      {isSheet && (
        <button
          type="button"
          class="grabber"
          aria-label={sheet === "full" ? strings.shrinkChat : strings.expandChat}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onClick={onSheetTap}
          onKeyDown={onGrabberKey}
        >
          <span aria-hidden="true" />
        </button>
      )}
      <div
        class="header"
        onPointerDown={isSheet ? onPointerDown : undefined}
        onPointerMove={isSheet ? onPointerMove : undefined}
        onPointerUp={isSheet ? onPointerUp : undefined}
        onPointerCancel={isSheet ? onPointerUp : undefined}
        onClick={isSheet ? onSheetTap : undefined}
      >
        <div class="title">
          <h2 id="cc-title">{bookingMode && config.booking ? config.booking.clinicName : config.botName}</h2>
          {sheet === "mini" && !bookingMode && (
            <p class="sheet-preview" data-testid="sheet-preview">
              {preview}
            </p>
          )}
        </div>
        {onExitTest && (
          <div class="test-mode">
            <span class="test-tag">TEST MODE</span>
            <button type="button" class="test-exit" onClick={onExitTest}>
              Exit
            </button>
          </div>
        )}
        <button type="button" class="close" aria-label={strings.close} onClick={onClose}>
          <span aria-hidden="true">×</span>
        </button>
      </div>
      {bookingBody ?? (
      <>
      <div class="scroll-wrap">
      <div
        class="scroll"
        ref={scrollRef as RefObject<HTMLDivElement>}
        onScroll={checkAway}
        onClick={(e) => {
          // Covers finished replies and one still streaming in.
          const link = (e.target as Element | null)?.closest?.("a[data-cc-nav]");
          if (link) onFollowLink?.();
        }}
      >
        <div class="messages" role="log" aria-live="polite" aria-relevant="additions">
          {messages.map((m) => (
            <div key={m.id} class={`msg ${m.role}`}>
              <Body text={m.content} images={m.images} apiBase={apiBase} />
            </div>
          ))}
        </div>
        {followUps.length > 0 && (
          <div class="follow-ups" role="group" aria-label={strings.followUps} key={latest?.id}>
            {followUps.map((q) => (
              <button key={q} type="button" class="follow-up" onClick={() => onSend(q)}>
                {q}
              </button>
            ))}
          </div>
        )}
        {pending && (
          <div class="msg bot" data-testid="pending">
            <Body text={pending} images={[]} apiBase={apiBase} />
          </div>
        )}
        {streaming && (
          <div class="typing" data-testid="typing" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>
      {away && (
        <button
          type="button"
          class={streaming ? "to-latest streaming" : "to-latest"}
          aria-label={strings.scrollToLatest}
          onClick={scrollToLatest}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <path d="M12 16.5 5.5 10l1.4-1.4 5.1 5.1 5.1-5.1L18.5 10z" />
          </svg>
        </button>
      )}
      </div>
      </>
      )}
      {!bookingMode && consent && !fallback && <ConsentCard strings={strings} {...consent} />}
      {bookingMode ? null : fallback ? (
        <FallbackForm strings={strings} onSubmit={onLead} />
      ) : (
        <div class="composer">
          <textarea
            ref={textareaRef}
            onFocus={() => {
              // Typing on a phone brings up the keyboard: give the conversation the whole screen.
              if (sheet && sheet !== "full") onSheet?.("full");
            }}
            rows={1}
            maxLength={LIMITS.messageMaxChars}
            placeholder={strings.placeholder}
            aria-label={strings.placeholder}
            value={draft}
            onInput={(e) => setDraft(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button type="button" class="send" aria-label={strings.send} disabled={streaming || !draft.trim()} onClick={submit}>
            {strings.send}
          </button>
        </div>
      )}
      {/* The AI note: visible from the moment the chat opens (AI Act transparency), under the message box. */}
      {!config.booking && <p class="disclosure">{strings.disclosure}</p>}
      {config.showBadge && (
        <div class="badge">
          <a href={apiBase} target="_blank" rel="noopener noreferrer">
            {strings.poweredBy}
          </a>
        </div>
      )}
    </div>
  );
}
