import { describe, expect, it } from "vitest";
import { selectPassages, type Candidate } from "@/lib/kb/search";

const c = (sourceId: string, kind: Candidate["kind"], score: number, extra: Partial<Candidate> = {}): Candidate => ({
  sourceId,
  kind,
  title: sourceId,
  caption: null,
  url: kind === "page" ? `https://shop.example/${sourceId}` : null,
  content: `${sourceId} unique words here`,
  score,
  ...extra,
});
const ids = (hits: Candidate[]) => hits.map((h) => h.sourceId);

describe("selectPassages", () => {
  it("drops passages under the floor, so fewer than k may be sent, or none", () => {
    const rows = [c("a", "text", 0.9), c("b", "page", 0.31), c("d", "page", 0.29), c("e", "text", 0.05)];
    expect(ids(selectPassages(rows, { k: 8, floor: 0.3 }))).toEqual(["a", "b"]);
    expect(selectPassages(rows, { k: 8, floor: 0.95 })).toEqual([]);
    expect(ids(selectPassages(rows, { k: 8 }))).toEqual(["a", "b", "d", "e"]);
  });

  it("lets pages in the visitor's page language replace the others, and only pages", () => {
    const rows = [
      c("guide-el", "page", 0.9, { language: "el" }),
      c("guide-en", "page", 0.8, { language: "en" }),
      c("doc", "document", 0.7),
      c("old", "page", 0.6, { language: null }),
    ];
    expect(ids(selectPassages(rows, { k: 8, language: "en" }))).toEqual(["guide-en", "doc", "old"]);
    expect(ids(selectPassages(rows, { k: 8, language: "el" }))).toEqual(["guide-el", "doc", "old"]);
    // A language the site has no pages in changes nothing.
    expect(ids(selectPassages(rows, { k: 8, language: "de" }))).toEqual(["guide-el", "guide-en", "doc", "old"]);
    expect(ids(selectPassages(rows, { k: 8, language: null }))).toEqual(["guide-el", "guide-en", "doc", "old"]);
  });

  it("skips a passage that repeats one already taken", () => {
    const text = "apply the butter to dry hair before washing and leave it on as long as possible then rinse well";
    const rows = [
      c("guide", "page", 0.9, { content: text }),
      c("guide-old", "page", 0.8, { content: `${text} thoroughly` }),
      c("shipping", "page", 0.7, { content: "orders ship within three working days by courier" }),
    ];
    expect(ids(selectPassages(rows, { k: 8, dedupe: true }))).toEqual(["guide", "shipping"]);
    expect(ids(selectPassages(rows, { k: 8 }))).toEqual(["guide", "guide-old", "shipping"]);
  });

  it("keeps slots for the other side when a source weight would fill them all", () => {
    const rows = [
      c("d1", "document", 0.5),
      c("d2", "document", 0.49),
      c("d3", "text", 0.48),
      c("d4", "text", 0.47),
      c("p1", "page", 0.6),
      c("p2", "page", 0.55),
      c("p3", "page", 0.5),
    ];
    // Knowledge base first: +0.15 puts all four of the owner's passages ahead of every page.
    expect(ids(selectPassages(rows, { k: 4, weight: -2 }))).toEqual(["d1", "d2", "d3", "d4"]);
    expect(ids(selectPassages(rows, { k: 4, weight: -2, reserve: 2 }))).toEqual(["d1", "d2", "p1", "p2"]);
    // Website first, the other way round.
    expect(ids(selectPassages(rows, { k: 3, weight: 2, reserve: 1 }))).toEqual(["p1", "p2", "d1"]);
    // Nothing is taken away when the other side already has its slots, or has nothing to give.
    expect(ids(selectPassages(rows, { k: 6, weight: -2, reserve: 2 }))).toEqual(["d1", "d2", "d3", "d4", "p1", "p2"]);
    expect(ids(selectPassages(rows.slice(0, 4), { k: 3, weight: -2, reserve: 2 }))).toEqual(["d1", "d2", "d3"]);
    // Balanced sources reserve nothing.
    expect(ids(selectPassages(rows, { k: 2, weight: 0, reserve: 2 }))).toEqual(["p1", "p2"]);
  });

  it("does not reserve a slot for a passage under the floor", () => {
    const rows = [c("d1", "document", 0.9), c("d2", "text", 0.8), c("p1", "page", 0.1)];
    expect(ids(selectPassages(rows, { k: 2, weight: -2, reserve: 1, floor: 0.3 }))).toEqual(["d1", "d2"]);
  });
});
