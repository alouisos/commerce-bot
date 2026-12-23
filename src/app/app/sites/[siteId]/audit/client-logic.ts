// The audit page's client-side decisions, kept pure so they can be tested without a browser.
import type { FixPreview, ProposedFix } from "@/lib/audit/fix";
import type { LikelyCause } from "@/lib/audit/types";
import { plural } from "./labels";

/** A preview, with the exact change it was made for. */
export type PreviewFor = { for: ProposedFix; out: FixPreview };

/** Two versions of a change are the same when every field the preview and the apply use is equal. */
export function sameFix(a: ProposedFix, b: ProposedFix): boolean {
  const key = (f: ProposedFix) => JSON.stringify(Object.entries(f).sort(([x], [y]) => x.localeCompare(y)));
  return key(a) === key(b);
}

/**
 * The preview of the change as it is now, or null. A preview made for an earlier version of the change
 * (edited since, even while that preview was still being made) is stale: the change must be previewed again.
 */
export function currentPreview(preview: PreviewFor | null, fix: ProposedFix | null): FixPreview | null {
  return preview && fix && sameFix(preview.for, fix) ? preview.out : null;
}

/** What asking the problem questions again found: a reviewer that failed counts as "couldn't check". */
export function rerunSummary(verdicts: ("good" | "problem" | null)[]): string {
  const good = verdicts.filter((v) => v === "good").length;
  const still = verdicts.filter((v) => v === "problem").length;
  const unchecked = verdicts.filter((v) => v === null).length;
  const parts = [`${good} now look${good === 1 ? "s" : ""} good`, `${still} still ${still === 1 ? "has a problem" : "have problems"}`];
  if (unchecked > 0) parts.push(`${unchecked} couldn't be checked`);
  return `${plural(verdicts.length, "problem question")} asked again: ${parts.join(", ")}. Run a full audit to save the results.`;
}

/** Earlier messages are ready to save when they end with the bot's reply (none at all is fine too). */
export function historyComplete(turns: { role: "user" | "assistant" }[]): boolean {
  return turns.length % 2 === 0;
}

/** Where on the page the lever behind a likely cause is changed. */
export function causeAnchor(cause: Exclude<LikelyCause, "unclear">): string {
  switch (cause) {
    case "shop_rules":
      return "#lever-guardrails";
    case "answer_style":
      return "#lever-answerStyle";
    case "personality":
      return "#lever-personality";
    case "model":
      return "#lever-chatModel";
    case "missing_knowledge":
    case "wrong_passages":
      return "#add-fact";
  }
}
