import { describe, expect, it } from "vitest";
import { bookingInputSchema } from "@/lib/bookings/input";

const valid = { sid: "sess-12345678", name: "Μαρία", email: "maria@x.gr", phone: "+30 694 123 4567", language: "el" };

describe("bookingInputSchema", () => {
  it("accepts a valid Greek request", () => {
    const r = bookingInputSchema.parse(valid);
    expect(r).toMatchObject({ name: "Μαρία", email: "maria@x.gr", phone: "+30 694 123 4567", language: "el" });
  });

  it("rejects a phone with too few digits", () => {
    expect(bookingInputSchema.safeParse({ ...valid, phone: "12345" }).success).toBe(false);
  });

  it("rejects a phone with letters", () => {
    expect(bookingInputSchema.safeParse({ ...valid, phone: "call me" }).success).toBe(false);
  });

  it("accepts phone punctuation and keeps it as typed, trimmed", () => {
    expect(bookingInputSchema.parse({ ...valid, phone: "  (210) 123-45.67  " }).phone).toBe("(210) 123-45.67");
  });

  it("strips newlines and control characters from every field", () => {
    const r = bookingInputSchema.parse({
      ...valid,
      name: "Maria\r\nBcc: evil@x.com",
      phone: "+30 694\n123 4567",
      bestTime: "after\t5pm\u0000",
    });
    expect(r.name).not.toMatch(/[\r\n]/);
    expect(r.name).toBe("Maria Bcc: evil@x.com");
    expect(r.phone).toBe("+30 694 123 4567");
    expect(r.bestTime).toBe("after 5pm");
  });

  it("lowercases the email", () => {
    expect(bookingInputSchema.parse({ ...valid, email: "  Maria@X.GR " }).email).toBe("maria@x.gr");
  });

  it("rejects an invalid email", () => {
    expect(bookingInputSchema.safeParse({ ...valid, email: "not-an-email" }).success).toBe(false);
  });

  it("defaults bestTime to an empty string", () => {
    expect(bookingInputSchema.parse(valid).bestTime).toBe("");
  });

  it("limits bestTime to 200 characters", () => {
    expect(bookingInputSchema.safeParse({ ...valid, bestTime: "x".repeat(200) }).success).toBe(true);
    expect(bookingInputSchema.safeParse({ ...valid, bestTime: "x".repeat(201) }).success).toBe(false);
  });

  it("accepts a 100-character name and rejects 101", () => {
    expect(bookingInputSchema.safeParse({ ...valid, name: "a".repeat(100) }).success).toBe(true);
    expect(bookingInputSchema.safeParse({ ...valid, name: "a".repeat(101) }).success).toBe(false);
  });

  it("rejects an empty name", () => {
    expect(bookingInputSchema.safeParse({ ...valid, name: " \r\n " }).success).toBe(false);
  });

  it("rejects a phone over 40 characters", () => {
    expect(bookingInputSchema.safeParse({ ...valid, phone: "1".repeat(41) }).success).toBe(false);
  });

  it("requires a session id", () => {
    expect(bookingInputSchema.safeParse({ ...valid, sid: undefined }).success).toBe(false);
  });
});
