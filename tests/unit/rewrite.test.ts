import { describe, expect, it } from "vitest";
import { rewriteInput, rewriteQuery } from "@/lib/chat/rewrite";
import { labelled } from "@/lib/kb/ingest";
import { CHUNK_MAX_CHARS, chunkText } from "@/lib/kb/chunk";

describe("rewriteInput", () => {
  it("gives the last turns, labelled by speaker, then the new message", () => {
    const history = Array.from({ length: 8 }, (_, i) => ({
      role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
      content: `turn ${i}`,
    }));
    expect(rewriteInput(" and for curly hair? ", history)).toBe(
      "Chat so far:\nVisitor: turn 2\nAssistant: turn 3\nVisitor: turn 4\nAssistant: turn 5\nVisitor: turn 6\nAssistant: turn 7\n\nNew message from the visitor:\nand for curly hair?",
    );
  });
  it("cuts long turns", () => {
    const input = rewriteInput("x".repeat(5000), [{ role: "assistant", content: "y".repeat(5000) }]);
    expect(input.length).toBeLessThan(1400);
  });
  it("has nothing to rewrite from on a first message", async () => {
    expect(await rewriteQuery("Do you ship to Cyprus?", [])).toBeNull();
  });
});

describe("passages", () => {
  it("say which document they are from", () => {
    expect(labelled(" Hair guide ", ["one", "two"])).toEqual(["From: Hair guide\none", "From: Hair guide\ntwo"]);
    expect(labelled("", ["one"])).toEqual(["one"]);
  });
  it("are about a screen of text by default", () => {
    const chunks = chunkText(Array.from({ length: 200 }, (_, i) => `Sentence number ${i} about hair care.`).join(" "));
    expect(chunks.length).toBeGreaterThan(4);
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(CHUNK_MAX_CHARS);
  });
});
