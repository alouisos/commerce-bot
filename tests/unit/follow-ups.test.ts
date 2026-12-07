import { describe, expect, it } from "vitest";
import { createFollowUpFilter, FOLLOW_UP_RULE, splitFollowUps } from "@/lib/chat/follow-ups";
import { buildSystemPrompt } from "@/lib/chat/prompt";

/** Runs chunks through a fresh filter and returns everything it let out. */
function streamed(chunks: string[]): string {
  const f = createFollowUpFilter();
  return chunks.map((c) => f.push(c)).join("") + f.flush();
}

/** Every way of cutting `text` into two chunks. */
const cuts = (text: string) => Array.from({ length: text.length + 1 }, (_, i) => [text.slice(0, i), text.slice(i)]);

describe("splitFollowUps", () => {
  it("takes the questions below [[next]] off the reply", () => {
    expect(splitFollowUps("Try the argan shampoo.\n\n[[next]]\nHow do I use it?\nDoes it suit curly hair?\n")).toEqual({
      text: "Try the argan shampoo.",
      followUps: ["How do I use it?", "Does it suit curly hair?"],
    });
  });

  it("leaves a reply without the block as it is", () => {
    expect(splitFollowUps("Hello!\n")).toEqual({ text: "Hello!\n", followUps: [] });
  });

  it("cleans bullets, numbering, quotes and bold; drops blanks, repeats and over-long lines; keeps three", () => {
    const raw = [
      "Answer.",
      "[[next]]",
      "- How do I use it?",
      "",
      "2. **What goes with it?**",
      '"Is it vegan?"',
      "how do i use it?",
      "x".repeat(91),
      "Do you ship to Greece?",
      "One too many?",
    ].join("\n");
    expect(splitFollowUps(raw).followUps).toEqual(["How do I use it?", "What goes with it?", "Is it vegan?"]);
  });

  it("an empty block gives no buttons", () => {
    expect(splitFollowUps("Thanks, bye!\n[[next]]\n")).toEqual({ text: "Thanks, bye!", followUps: [] });
  });
});

describe("createFollowUpFilter", () => {
  const reply = "Use it twice a week [like this].\n\n[[next]]\nHow often?\nWhat else?";

  it("never lets the block out, however the stream is cut", () => {
    for (const [a, b] of cuts(reply)) expect(streamed([a, b])).toBe("Use it twice a week [like this].");
    expect(streamed([...reply])).toBe("Use it twice a week [like this].");
  });

  it("lets a reply without the block through whole, brackets and trailing space included", () => {
    const plain = "See [[image:abc]] and [the page](https://x.test) [[ne]]\n";
    for (const [a, b] of cuts(plain)) expect(streamed([a, b])).toBe(plain);
  });

  it("is in the system prompt", () => {
    const p = buildSystemPrompt({ botName: "Mila", name: "Shop", guardrails: "", personality: "friendly", personalityNotes: "" });
    expect(p).toContain(FOLLOW_UP_RULE);
  });
});
