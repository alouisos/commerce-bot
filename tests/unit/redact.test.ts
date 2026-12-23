import { describe, expect, it } from "vitest";
import { redactEmails, redactPhones } from "@/lib/privacy/redact";

describe("redactEmails", () => {
  it("replaces a plain address", () => {
    expect(redactEmails("Write to bob@x.com now")).toBe("Write to [email] now");
  });
  it("handles plus, dots and subdomains", () => {
    expect(redactEmails("first.last+tag@mail.example.co.uk")).toBe("[email]");
  });
  it("handles addresses inside punctuation", () => {
    expect(redactEmails("(bob@x.com), <a.b@c.org>; \"d@e.io\".")).toBe("([email]), <[email]>; \"[email]\".");
  });
  it("leaves text without addresses unchanged", () => {
    const t = "Ask @support about 5 @ 3pm, see example.com";
    expect(redactEmails(t)).toBe(t);
  });
});

describe("redactPhones", () => {
  it("replaces an international number with spaces", () => {
    expect(redactPhones("call +30 694 123 4567")).toBe("call [phone]");
  });
  it("handles dashes, dots and brackets", () => {
    expect(redactPhones("(210) 123-4567 or 210.123.4567")).toBe("[phone] or [phone]");
  });
  it("leaves short numbers alone", () => {
    expect(redactPhones("size 250 ml, 3 for 2, order 123456")).toBe("size 250 ml, 3 for 2, order 123456");
  });
});
