import { describe, expect, it } from "vitest";
import { SEARCH_CONTEXT_MAX_CHARS, searchQueries } from "@/lib/chat/answer";
import { buildSystemPrompt, VISITOR_RULES } from "@/lib/chat/prompt";
import { interleaveHits } from "@/lib/kb/search";
import type { KnowledgeHit } from "@/lib/kb/search";

const hit = (sourceId: string, score: number): KnowledgeHit => ({
  sourceId,
  kind: "page",
  title: sourceId,
  caption: null,
  url: null,
  content: sourceId,
  score,
});

describe("searchQueries", () => {
  it("is the message and page title alone at the start of a conversation", () => {
    expect(searchQueries("Which shampoo for frizz?", "Shampoos", [])).toEqual(["Which shampoo for frizz? Shampoos"]);
  });

  it("adds a query with the visitor's previous messages, so a follow-up keeps its subject", () => {
    const history = [
      { role: "user" as const, content: "Hi" },
      { role: "assistant" as const, content: "Hello! How can I help?" },
      { role: "user" as const, content: "Which shampoo is best for frizzy hair?" },
      { role: "assistant" as const, content: "Is your hair colour-treated?" },
    ];
    const [latest, inContext] = searchQueries("I don't have coloured hair", "Shop", history);
    expect(latest).toBe("I don't have coloured hair Shop");
    // The last two visitor messages, never the bot's.
    expect(inContext).toBe("Hi\nWhich shampoo is best for frizzy hair?\nI don't have coloured hair Shop");
  });

  it("keeps only the latest two visitor messages, cut to the most recent characters", () => {
    const long = "x".repeat(SEARCH_CONTEXT_MAX_CHARS * 2);
    const history = [
      { role: "user" as const, content: "first" },
      { role: "user" as const, content: "second" },
      { role: "user" as const, content: long },
    ];
    const [, inContext] = searchQueries("now", "", history);
    expect(inContext).not.toContain("first");
    expect(inContext).toBe(`${"x".repeat(SEARCH_CONTEXT_MAX_CHARS)}\nnow`);
  });
});

describe("interleaveHits", () => {
  it("takes hits from each list in turn, each source once, at most k", () => {
    // The colour-care list scores higher, but the conversation's list still gets its share.
    const colour = [hit("colour-shampoo", 0.8), hit("colour-mask", 0.78), hit("shared", 0.7)];
    const frizz = [hit("frizz-shampoo", 0.6), hit("shared", 0.58), hit("frizz-serum", 0.55)];
    expect(interleaveHits([colour, frizz], 4).map((h) => h.sourceId)).toEqual([
      "colour-shampoo",
      "frizz-shampoo",
      "colour-mask",
      "shared",
    ]);
    expect(interleaveHits([colour, frizz], 10).map((h) => h.sourceId)).toEqual([
      "colour-shampoo",
      "frizz-shampoo",
      "colour-mask",
      "shared",
      "frizz-serum",
    ]);
  });

  it("skips sources another list already gave, so a list that starts the same still adds its own", () => {
    const alone = [hit("colour-shampoo", 0.45), hit("colour-mask", 0.33), hit("frizz-shampoo", 0.15)];
    const inContext = [hit("colour-shampoo", 0.57), hit("frizz-shampoo", 0.49), hit("colour-mask", 0.42)];
    expect(interleaveHits([alone, inContext], 2).map((h) => h.sourceId)).toEqual(["colour-shampoo", "frizz-shampoo"]);
  });

  it("is the list itself for one list, and empty for none", () => {
    const one = [hit("a", 0.9), hit("b", 0.8)];
    expect(interleaveHits([one], 6)).toEqual(one);
    expect(interleaveHits([], 6)).toEqual([]);
  });
});

describe("visitor rules", () => {
  it("are in both answer styles", () => {
    const site = { botName: "Mia", name: "Shop", guardrails: "", personality: "friendly", personalityNotes: "" } as const;
    for (const answerStyle of ["factual", "sales"]) {
      const p = buildSystemPrompt({ ...site, answerStyle });
      for (const rule of VISITOR_RULES) expect(p.split("\n")).toContain(rule);
    }
  });
});
