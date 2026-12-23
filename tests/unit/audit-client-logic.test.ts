import { describe, expect, it } from "vitest";
import { causeAnchor, currentPreview, historyComplete, rerunSummary, sameFix } from "@/app/app/sites/[siteId]/audit/client-logic";
import type { FixPreview, ProposedFix } from "@/lib/audit/fix";

const fix = (after: string, expectation = "Recommends the care routine."): ProposedFix => ({
  lever: "guardrails",
  after,
  explanation: "Adds a rule.",
  expectation,
});
const out = { reply: { answer: "Previewed." }, review: null } as unknown as FixPreview;

describe("the fix preview", () => {
  it("counts only for the change exactly as it is now", () => {
    const made = fix("Rule A");
    expect(currentPreview({ for: made, out }, made)).toBe(out);
    // An equal copy (field order aside) is the same change.
    expect(currentPreview({ for: made, out }, Object.fromEntries(Object.entries(made).reverse()) as ProposedFix)).toBe(out);
  });

  it("is stale once the change was edited, even if the preview arrives after the edit", () => {
    const made = fix("Rule A");
    // The owner edits while the preview is in flight; the old preview then resolves.
    const edited = fix("Rule A, edited");
    expect(currentPreview({ for: made, out }, edited)).toBeNull();
    expect(currentPreview({ for: made, out }, fix("Rule A", "Something else"))).toBeNull();
    expect(currentPreview(null, made)).toBeNull();
    expect(sameFix(made, edited)).toBe(false);
  });
});

describe("re-running the problem questions", () => {
  it("counts a failed review as couldn't check, not as a problem", () => {
    expect(rerunSummary(["good", "problem", null])).toBe(
      "3 problem questions asked again: 1 now looks good, 1 still has a problem, 1 couldn't be checked. Run a full audit to save the results.",
    );
    expect(rerunSummary(["good", "good"])).toBe(
      "2 problem questions asked again: 2 now look good, 0 still have problems. Run a full audit to save the results.",
    );
  });
});

describe("the case editor", () => {
  it("is ready to save only when the earlier messages end with the bot's reply", () => {
    expect(historyComplete([])).toBe(true);
    expect(historyComplete([{ role: "user" }])).toBe(false);
    expect(historyComplete([{ role: "user" }, { role: "assistant" }])).toBe(true);
  });
});

describe("likely causes", () => {
  it("link to the lever behind them", () => {
    expect(causeAnchor("shop_rules")).toBe("#lever-guardrails");
    expect(causeAnchor("answer_style")).toBe("#lever-answerStyle");
    expect(causeAnchor("personality")).toBe("#lever-personality");
    expect(causeAnchor("model")).toBe("#lever-chatModel");
    expect(causeAnchor("missing_knowledge")).toBe("#add-fact");
    expect(causeAnchor("wrong_passages")).toBe("#add-fact");
  });
});
