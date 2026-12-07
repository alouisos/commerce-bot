// Pure helpers: the follow-up questions the model writes after its reply, below a [[next]] line.
// The visitor sees them as buttons under the reply; tapping one sends it as their next message.

export const FOLLOW_UP_MARKER = "[[next]]";
/** At most this many buttons, each at most this long (longer ones are dropped, not cut). */
export const FOLLOW_UPS_MAX = 3;
export const FOLLOW_UP_MAX_CHARS = 90;

/** The prompt rule that asks for them. */
export const FOLLOW_UP_RULE = [
  `- After your reply, write ${FOLLOW_UP_MARKER} on its own line, then 2 or 3 short questions the visitor might want to ask you next, one per line, with no numbering or bullets. The visitor sees them as buttons and taps one to ask it.`,
  "  Write them as the visitor's own words, in the visitor's language, at most 8 words each. Make each one a natural next step from your reply that the KNOWLEDGE or PAGE can answer: about a product you mentioned, how to use it, what goes well with it, which one suits them, or how to order. Never repeat what was already asked or answered.",
  `  When the visitor is clearly finished (thanks, goodbye) write nothing after the reply, not even ${FOLLOW_UP_MARKER}.`,
].join("\n");

/** A short reminder for the per-message context, so a long history without the block doesn't talk the model out of it. */
export const FOLLOW_UP_REMINDER = `Remember: end with ${FOLLOW_UP_MARKER} and the visitor's possible next questions, as the rules say.`;

/** The reply without the block, and its questions: cleaned, deduplicated, at most FOLLOW_UPS_MAX. */
export function splitFollowUps(raw: string): { text: string; followUps: string[] } {
  const at = raw.indexOf(FOLLOW_UP_MARKER);
  if (at === -1) return { text: raw, followUps: [] };
  const text = raw.slice(0, at).replace(/\s+$/, "");
  const followUps: string[] = [];
  for (const line of raw.slice(at + FOLLOW_UP_MARKER.length).split("\n")) {
    const q = line
      .trim()
      .replace(/^(?:[-*•]|\d+[.)])\s+/, "")
      .replace(/^["“«]|["”»]$/g, "")
      .replace(/\*\*/g, "")
      .trim();
    if (!q || q.length > FOLLOW_UP_MAX_CHARS || q.includes(FOLLOW_UP_MARKER)) continue;
    if (followUps.some((f) => f.toLowerCase() === q.toLowerCase())) continue;
    followUps.push(q);
    if (followUps.length === FOLLOW_UPS_MAX) break;
  }
  return { text, followUps };
}

/**
 * Streaming filter that hides the block from live deltas: text that could be the start of the marker is held
 * back until it can't be (then released), and from the marker on nothing more is passed through.
 */
export function createFollowUpFilter(): { push(chunk: string): string; flush(): string } {
  let held = "";
  let cut = false;
  return {
    push(chunk) {
      if (cut) return "";
      const buf = held + chunk;
      held = "";
      const at = buf.indexOf(FOLLOW_UP_MARKER);
      if (at !== -1) {
        cut = true;
        return buf.slice(0, at).replace(/\s+$/, "");
      }
      // Hold back a tail that is a prefix of the marker (and any whitespace before it, so a reply doesn't end
      // with a stray newline in the stream).
      for (let n = Math.min(FOLLOW_UP_MARKER.length - 1, buf.length); n > 0; n--) {
        if (FOLLOW_UP_MARKER.startsWith(buf.slice(-n))) {
          let start = buf.length - n;
          while (start > 0 && /\s/.test(buf[start - 1])) start--;
          held = buf.slice(start);
          return buf.slice(0, start);
        }
      }
      const ws = /\s+$/.exec(buf);
      if (ws) {
        held = ws[0];
        return buf.slice(0, ws.index);
      }
      return buf;
    },
    flush() {
      if (cut) return "";
      const out = held;
      held = "";
      return out;
    },
  };
}
