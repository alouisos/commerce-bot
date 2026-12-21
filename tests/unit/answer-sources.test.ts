import { describe, expect, it } from "vitest";
import { buildContext, buildSystemPrompt } from "@/lib/chat/prompt";
import { SOURCE_WEIGHTS, sourceBias, sourceRule, toSourceWeight } from "@/lib/chat/sources";
import { rankHits, type KnowledgeHit } from "@/lib/kb/search";
import type { PageContext } from "@/shared/widget-protocol";

type Row = Omit<KnowledgeHit, "score"> & { score: number | string };

const row = (sourceId: string, kind: KnowledgeHit["kind"], score: number | string): Row => ({
  sourceId,
  kind,
  title: sourceId,
  caption: null,
  url: kind === "page" ? `https://shop.example/${sourceId}` : null,
  content: `${sourceId} text`,
  score,
});

/** searchKnowledge's ranking before answer sources existed, verbatim. */
function previousRanking(rows: Row[], k: number): KnowledgeHit[] {
  const copy = [...rows];
  copy.sort((a, b) => Number(b.score) - Number(a.score));
  const seen = new Set<string>();
  const hits: KnowledgeHit[] = [];
  for (const r of copy) {
    if (seen.has(r.sourceId)) continue;
    seen.add(r.sourceId);
    hits.push({ ...r, score: Number(r.score) });
    if (hits.length === k) break;
  }
  return hits;
}

/** A deterministic pseudo-random sequence, so the comparison covers many shapes without being flaky. */
function lcg(seed: number) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
}

describe("answer sources ranking", () => {
  it("balanced ranks exactly as before: same hits, same order, same scores", () => {
    const rand = lcg(42);
    const kinds: KnowledgeHit["kind"][] = ["page", "text", "document", "image"];
    for (let n = 0; n < 200; n++) {
      const rows = Array.from({ length: Math.floor(rand() * 30) }, () =>
        row(`s${Math.floor(rand() * 10)}`, kinds[Math.floor(rand() * 4)], (Math.round(rand() * 100) / 100).toString()),
      );
      const k = 1 + Math.floor(rand() * 8);
      expect(rankHits(rows, k, 0)).toEqual(previousRanking(rows, k));
      expect(rankHits(rows, k)).toEqual(previousRanking(rows, k));
    }
  });

  const rows = [row("kb", "document", 0.7), row("web", "page", 0.62), row("note", "text", 0.5)];
  const order = (w: (typeof SOURCE_WEIGHTS)[number]) => rankHits(rows, 3, w).map((h) => h.sourceId);

  it("leaning settles near-ties only; first lets the favoured side win unless clearly less relevant", () => {
    expect(order(0)).toEqual(["kb", "web", "note"]);
    expect(order(1)).toEqual(["kb", "web", "note"]); // 0.62 + 0.05 < 0.70
    expect(order(2)).toEqual(["web", "kb", "note"]); // 0.62 + 0.15 > 0.70
    expect(order(-1)).toEqual(["kb", "web", "note"]); // 0.50 + 0.05 < 0.62
    expect(order(-2)).toEqual(["kb", "note", "web"]); // 0.50 + 0.15 > 0.62
  });

  it("takes up to perDocument passages of an owner's document or note, and still one per page or image", () => {
    const many = [
      row("doc", "document", 0.9),
      row("doc", "document", 0.8),
      row("doc", "document", 0.7),
      row("web", "page", 0.6),
      row("web", "page", 0.5),
      row("note", "text", 0.4),
      row("note", "text", 0.3),
      row("img", "image", 0.2),
      row("img", "image", 0.1),
    ];
    expect(rankHits(many, 8, 0, 2).map((h) => [h.sourceId, h.score])).toEqual([
      ["doc", 0.9],
      ["doc", 0.8],
      ["web", 0.6],
      ["note", 0.4],
      ["note", 0.3],
      ["img", 0.2],
    ]);
    expect(rankHits(many, 3, 0, 2).map((h) => h.sourceId)).toEqual(["doc", "doc", "web"]);
    expect(rankHits(many, 8, 0, 1).map((h) => h.sourceId)).toEqual(["doc", "web", "note", "img"]);
  });

  it("keeps each hit's own similarity as its score", () => {
    expect(rankHits(rows, 3, 2).map((h) => h.score)).toEqual([0.62, 0.7, 0.5]);
  });

  it("biases only the favoured side", () => {
    expect(sourceBias("page", 2)).toBe(0.15);
    expect(sourceBias("page", 1)).toBe(0.05);
    expect(sourceBias("text", 1)).toBe(0);
    expect(sourceBias("document", -2)).toBe(0.15);
    expect(sourceBias("image", -1)).toBe(0.05);
    expect(sourceBias("page", -1)).toBe(0);
    for (const kind of ["page", "text", "document", "image"] as const) expect(sourceBias(kind, 0)).toBe(0);
  });

  it("reads anything but the five steps as balanced", () => {
    expect(toSourceWeight(2)).toBe(2);
    expect(toSourceWeight(3)).toBe(0);
    expect(toSourceWeight(1.5)).toBe(0);
    expect(toSourceWeight("1")).toBe(0);
    expect(toSourceWeight(null)).toBe(0);
  });
});

describe("answer sources in the prompt", () => {
  const site = { botName: "Bot", name: "Shop", guardrails: "", personality: "friendly" as const, personalityNotes: "" };

  it("balanced adds no rule: the system prompt is as before", () => {
    expect(sourceRule(0)).toBeNull();
    expect(buildSystemPrompt({ ...site, sourceWeight: 0 })).toBe(buildSystemPrompt(site));
    expect(buildSystemPrompt(site)).not.toContain("disagree");
  });

  it("says which side to trust, softer when only leaning", () => {
    expect(buildSystemPrompt({ ...site, sourceWeight: -2 })).toContain(
      "- When the shop's knowledge base (entries marked Shop knowledge base) and the website (entries marked Website page, and the PAGE section) disagree, trust the knowledge base: it overrides the website.",
    );
    expect(sourceRule(-1)).toContain("prefer the knowledge base, unless the website answers the question more directly");
    expect(sourceRule(1)).toContain("prefer the website, unless the knowledge base answers the question more directly");
    expect(sourceRule(2)).toContain("trust the website: it overrides the knowledge base");
    // Right after the rule it qualifies.
    const lines = buildSystemPrompt({ ...site, sourceWeight: 2 }).split("\n");
    expect(lines[lines.findIndex((l) => l.startsWith("- Take product facts only from")) + 1]).toBe(sourceRule(2));
    const factual = buildSystemPrompt({ ...site, sourceWeight: 2, answerStyle: "factual" }).split("\n");
    expect(factual[factual.findIndex((l) => l.startsWith("- Answer only from")) + 1]).toBe(sourceRule(2));
  });

  it("labels each knowledge entry with where it comes from", () => {
    const page: PageContext = { url: "https://shop.example/", title: "Home", lang: null, headings: [], visibleText: "", product: null, kind: "home" };
    const ctx = buildContext(page, [{ ...row("web", "page", 0.6), score: 0.6 }, { ...row("kb", "text", 0.5), score: 0.5 }], []);
    expect(ctx).toContain("Website page: [web](https://shop.example/web)\nweb text");
    expect(ctx).toContain("Shop knowledge base: kb\nkb text");
  });
});
