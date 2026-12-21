import { describe, expect, it } from "vitest";
import { searchQuery } from "@/lib/chat/answer";

describe("searchQuery", () => {
  it("is the message and the page's title when the conversation starts", () => {
    expect(searchQuery("Is it vegan?", [], "Butter - Shop")).toBe("Is it vegan? Butter - Shop");
  });

  it("puts what the message follows from before it: the visitor's last two messages and the end of the last reply", () => {
    const history = [
      { role: "user" as const, content: "Hello" },
      { role: "assistant" as const, content: "Hi! How can I help?" },
      { role: "user" as const, content: "  I have oily, wavy hair that frizzes " },
      { role: "assistant" as const, content: "Here is a routine:\n\n- Shampoo\n- Butter\n\nDo you use heat tools or colour your hair?" },
      { role: "user" as const, content: "Rarely, and I never dyed it" },
      { role: "assistant" as const, content: "Then start here.\n\nWant to try the small sizes first?" },
    ];
    expect(searchQuery("Yes", history, "Shop")).toBe(
      ["I have oily, wavy hair that frizzes", "Rarely, and I never dyed it", "Want to try the small sizes first?", "Yes Shop"].join("\n"),
    );
  });

  it("cuts long earlier messages and a long closing paragraph, so the new message still leads the search", () => {
    const history = [
      { role: "user" as const, content: "a".repeat(1000) },
      { role: "assistant" as const, content: `${"b".repeat(500)}?` },
    ];
    const [earlier, tail, now] = searchQuery("Which one?", history, "Shop").split("\n");
    expect(earlier).toBe("a".repeat(300));
    expect(tail).toBe(`${"b".repeat(199)}?`);
    expect(now).toBe("Which one? Shop");
  });

  it("leaves out a reply that isn't the last thing said", () => {
    const history = [
      { role: "assistant" as const, content: "Old question?" },
      { role: "user" as const, content: "First" },
    ];
    expect(searchQuery("Second", history, "Shop")).toBe("First\nSecond Shop");
  });
});
