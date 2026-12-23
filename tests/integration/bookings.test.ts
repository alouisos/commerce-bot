import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { bookings } from "@/db/schema";
import { createBooking } from "@/lib/bookings/create";
import { listBookings } from "@/lib/bookings/list";
import { setProviderForTests, type OutgoingEmail } from "@/lib/email/provider";
import { getSiteByPublicKey } from "@/lib/sites";
import { WidgetError, type WidgetSite } from "@/lib/widget/guard";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";

// sendEmail only reaches the provider when email is configured; the env is parsed lazily, on first use.
vi.hoisted(() => {
  process.env.RESEND_API_KEY = "re_test";
  process.env.EMAIL_FROM = "Concierge <notify@concierge.test>";
});

let sent: OutgoingEmail[] = [];

beforeEach(async () => {
  await resetDb();
  sent = [];
  setProviderForTests({ send: async (m) => (sent.push(m), { id: "re_1" }) });
});
afterEach(() => setProviderForTests(null));

let sidN = 0;
const body = (over: Record<string, unknown> = {}) => ({
  sid: `sess-${String(++sidN).padStart(8, "0")}`,
  name: "Maria Papadopoulou",
  email: "Maria@Example.com",
  phone: "+30 694 123 4567",
  bestTime: "Weekday mornings",
  language: "en",
  ...over,
});

async function bookingSite(over: Parameters<typeof makeSite>[1] = {}): Promise<WidgetSite> {
  const account = await makeAccount();
  const owner = await makeUser("owner@clinic.test");
  await makeMembership(account.id, owner.id, "owner");
  // The bookings email must belong to a member of the account.
  await makeMembership(account.id, (await makeUser("desk@clinic.test")).id, "admin");
  const s = await makeSite(account.id, {
    name: "Smile Dental",
    purpose: "booking",
    clinicPhone: "+30 210 000 0000",
    clinicAddress: "1 Main St, Athens",
    bookingsEmail: "desk@clinic.test",
    ...over,
  });
  return (await getSiteByPublicKey(s.publicKey))!;
}

const byTo = (to: string) => sent.filter((m) => m.to === to);
const header = (m: OutgoingEmail, name: string) =>
  Object.entries(m.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

describe("createBooking", () => {
  it("saves the request and emails the clinic and the visitor", async () => {
    const site = await bookingSite();
    const { id, sent: done } = await createBooking(site, body(), "1.2.3.4");
    await done;

    const [row] = await db.select().from(bookings).where(eq(bookings.id, id));
    expect(row).toMatchObject({
      siteId: site.id,
      name: "Maria Papadopoulou",
      email: "maria@example.com",
      phone: "+30 694 123 4567",
      bestTime: "Weekday mornings",
      language: "en",
      clinicEmailStatus: "sent",
      visitorEmailStatus: "sent",
    });

    expect(sent).toHaveLength(2);
    const [clinic] = byTo("desk@clinic.test");
    expect(clinic.subject).toBe("New appointment request: Maria Papadopoulou");
    expect(header(clinic, "Reply-To")).toBe("maria@example.com");
    expect(clinic.text).toContain("+30 694 123 4567");
    expect(clinic.text).toContain("maria@example.com");
    expect(clinic.text).toContain("Weekday mornings");
    expect(clinic.text).toContain(`/app/sites/${site.id}/bookings`);
    expect(clinic.text.toLowerCase()).not.toContain("confirmed appointment");

    const [visitor] = byTo("maria@example.com");
    expect(visitor.from).toBe('"Smile Dental" <notify@concierge.test>');
    expect(header(visitor, "Reply-To")).toBe("desk@clinic.test");
    expect(visitor.text).toContain("Smile Dental");
    expect(visitor.text).toContain("+30 210 000 0000");
    expect(visitor.text).toContain("1 Main St, Athens");
    expect(visitor.text).toContain("https://example.com");
    expect(visitor.text).toMatch(/call you soon/i);
    expect(visitor.text).toMatch(/not a confirmed appointment/i);
  });

  it("emails every owner when no bookings email is set, and the visitor gets no Reply-To", async () => {
    const site = await bookingSite({ bookingsEmail: null, clinicWebsite: "https://smile.example" });
    const other = await makeUser("second@clinic.test");
    await makeMembership(site.accountId, other.id, "owner");
    const admin = await makeUser("admin@clinic.test");
    await makeMembership(site.accountId, admin.id, "admin");

    await (await createBooking(site, body(), "1.2.3.4")).sent;
    expect(sent.map((m) => m.to).sort()).toEqual(["maria@example.com", "owner@clinic.test", "second@clinic.test"]);
    const visitor = byTo("maria@example.com")[0];
    expect(header(visitor, "Reply-To")).toBeUndefined();
    expect(visitor.text).toContain("https://smile.example");
    expect(visitor.text).not.toContain("https://example.com");
  });

  it("writes the visitor email in the booking's language and the clinic email in the site's", async () => {
    const site = await bookingSite({ defaultLanguage: "en" });
    await (await createBooking(site, body({ language: "el", name: "Μαρία" }), "1.2.3.4")).sent;

    const visitor = byTo("maria@example.com")[0];
    expect(visitor.subject).toMatch(/[α-ω]/i);
    expect(visitor.text).toContain("θα σας καλέσει");
    expect(visitor.text).toContain("δεν είναι επιβεβαιωμένο ραντεβού");
    const clinic = byTo("desk@clinic.test")[0];
    expect(clinic.subject).toBe("New appointment request: Μαρία");

    const [row] = await listBookings(site.id);
    expect(row.language).toBe("el");
  });

  it("writes the clinic email in Greek on a Greek site", async () => {
    const site = await bookingSite({ defaultLanguage: "el" });
    await (await createBooking(site, body({ language: "en" }), "1.2.3.4")).sent;
    expect(byTo("desk@clinic.test")[0].subject).toBe("Νέο αίτημα ραντεβού: Maria Papadopoulou");
    expect(byTo("maria@example.com")[0].text).toMatch(/call you soon/i);
  });

  it("stores and writes English for any language but Greek, even on a Greek site (the form was in English)", async () => {
    const site = await bookingSite({ defaultLanguage: "el" });
    await (await createBooking(site, body({ language: "de" }), "1.2.3.4")).sent;
    expect((await listBookings(site.id))[0].language).toBe("en");
    expect(byTo("maria@example.com")[0].text).toMatch(/call you soon/i);
  });

  it("skips the visitor email for a second request from the same address within a day", async () => {
    const site = await bookingSite();
    const t0 = new Date();
    await (await createBooking(site, body(), "1.2.3.4", { now: t0 })).sent;
    sent = [];
    const second = await createBooking(site, body({ email: "maria@example.com" }), "1.2.3.4", {
      now: new Date(t0.getTime() + 60_000),
    });
    await second.sent;

    expect(sent.map((m) => m.to)).toEqual(["desk@clinic.test"]);
    const [row] = await db.select().from(bookings).where(eq(bookings.id, second.id));
    expect(row).toMatchObject({ clinicEmailStatus: "sent", visitorEmailStatus: "skipped" });
  });

  it("sends one confirmation for two quick requests from the same address", async () => {
    const site = await bookingSite();
    // A slow provider: the second request's check runs while the first confirmation is still being sent.
    setProviderForTests({ send: async (m) => (await new Promise((r) => setTimeout(r, 50)), sent.push(m), { id: "re_1" }) });
    const a = await createBooking(site, body(), "1.2.3.4");
    const b = await createBooking(site, body(), "1.2.3.4");
    await Promise.all([a.sent, b.sent]);
    expect(byTo("maria@example.com")).toHaveLength(1);
    expect(byTo("desk@clinic.test")).toHaveLength(2);
    const statuses = (await db.select().from(bookings)).map((r) => r.visitorEmailStatus).sort();
    expect(statuses).toEqual(["sent", "skipped"]);
  });

  it("sends at most 100 confirmations per site in a rolling day, then skips", async () => {
    const site = await bookingSite();
    const now = new Date();
    const old = { siteId: site.id, name: "X", phone: "+30 694 123 4567", language: "en", visitorEmailStatus: "sent" as const };
    await db.insert(bookings).values(
      Array.from({ length: 99 }, (_, i) => ({ ...old, email: `v${i}@x.test`, createdAt: new Date(now.getTime() - 23 * 3600_000) })),
    );
    await db.insert(bookings).values({ ...old, email: "older@x.test", createdAt: new Date(now.getTime() - 25 * 3600_000) });
    const hundredth = await createBooking(site, body({ email: "a@x.test" }), "1.2.3.4", { now });
    await hundredth.sent;
    const over = await createBooking(site, body({ email: "b@x.test" }), "1.2.3.4", { now });
    await over.sent;
    expect(byTo("a@x.test")).toHaveLength(1);
    expect(byTo("b@x.test")).toHaveLength(0);
    expect(byTo("desk@clinic.test")).toHaveLength(2);
    const [row] = await db.select().from(bookings).where(eq(bookings.id, over.id));
    expect(row).toMatchObject({ clinicEmailStatus: "sent", visitorEmailStatus: "skipped" });
  });

  it("emails the owners instead, with no Reply-To, when the bookings email is no longer a member", async () => {
    const site = await bookingSite({ bookingsEmail: "gone@clinic.test" });
    await (await createBooking(site, body(), "1.2.3.4")).sent;
    expect(sent.map((m) => m.to).sort()).toEqual(["maria@example.com", "owner@clinic.test"]);
    expect(header(byTo("maria@example.com")[0], "Reply-To")).toBeUndefined();
  });

  it("emails the visitor again after a day", async () => {
    const site = await bookingSite();
    const first = await createBooking(site, body(), "1.2.3.4");
    await first.sent;
    await db
      .update(bookings)
      .set({ createdAt: new Date(Date.now() - 25 * 3600_000) })
      .where(eq(bookings.id, first.id));
    sent = [];
    await (await createBooking(site, body(), "1.2.3.4")).sent;
    expect(sent.map((m) => m.to).sort()).toEqual(["desk@clinic.test", "maria@example.com"]);
  });

  it("keeps the booking and marks both emails failed when the provider throws", async () => {
    const site = await bookingSite();
    setProviderForTests({
      send: async () => {
        throw new Error("provider down");
      },
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await createBooking(site, body(), "1.2.3.4");
    await expect(res.sent).resolves.toBeUndefined();
    err.mockRestore();

    const [row] = await db.select().from(bookings).where(eq(bookings.id, res.id));
    expect(row).toMatchObject({ clinicEmailStatus: "failed", visitorEmailStatus: "failed" });
  });

  it("refuses an assistant-purpose site with 409", async () => {
    const site = await bookingSite({ purpose: "assistant" });
    await expect(createBooking(site, body(), "1.2.3.4")).rejects.toMatchObject({ status: 409 });
    expect(await db.select().from(bookings)).toHaveLength(0);
  });

  it("rejects invalid input with 400", async () => {
    const site = await bookingSite();
    const p = createBooking(site, body({ phone: "call me" }), "1.2.3.4");
    await expect(p).rejects.toBeInstanceOf(WidgetError);
    await expect(p).rejects.toMatchObject({ status: 400 });
  });

  it("allows five requests an hour per session, then 429", async () => {
    const site = await bookingSite();
    const sid = "sess-same-0001";
    for (let i = 0; i < 5; i++) await (await createBooking(site, body({ sid }), "1.2.3.4")).sent;
    await expect(createBooking(site, body({ sid }), "1.2.3.4")).rejects.toMatchObject({ status: 429 });
    expect(await db.select().from(bookings)).toHaveLength(5);
  });

  it("cuts a long name to 60 characters in the subject, with no line breaks", async () => {
    const site = await bookingSite();
    await (await createBooking(site, body({ name: `${"A".repeat(50)}\r\nBcc: x@evil.test ${"B".repeat(30)}` }), "1.2.3.4")).sent;
    const clinic = byTo("desk@clinic.test")[0];
    expect(clinic.subject).toBe(`New appointment request: ${"A".repeat(50)} Bcc: x@ev`);
    expect(clinic.subject).not.toMatch(/[\r\n]/);
  });

  it("cuts a 120-character name to 60 in the subject", async () => {
    const site = await bookingSite();
    // Names over 100 are refused, so the subject cut is tested on the email builder's input directly.
    const { clinicEmail } = await import("@/lib/bookings/emails");
    const mail = clinicEmail(
      site,
      {
        name: "N".repeat(120),
        email: "a@b.c",
        phone: "+30 210 000 0000",
        bestTime: "",
        language: "en",
        createdAt: new Date(),
      },
      "http://x/app",
    );
    expect(mail.subject).toBe(`New appointment request: ${"N".repeat(60)}`);
    expect(mail.subject).not.toMatch(/[\r\n]/);
  });
});

describe("listBookings", () => {
  it("lists a site's bookings newest first", async () => {
    const site = await bookingSite();
    const a = await createBooking(site, body({ email: "a@x.test" }), "1.2.3.4");
    const b = await createBooking(site, body({ email: "b@x.test" }), "1.2.3.4");
    await Promise.all([a.sent, b.sent]);
    await db.update(bookings).set({ createdAt: new Date(Date.now() - 3600_000) }).where(eq(bookings.id, a.id));
    expect((await listBookings(site.id)).map((r) => r.id)).toEqual([b.id, a.id]);
    expect(await listBookings(site.id, 1)).toHaveLength(1);
  });

  it("the visitor email does not repeat the visitor's name", async () => {
    const site = await bookingSite();
    const { sent: done } = await createBooking(site, body({ name: "Visit evil.example now" }), "1.2.3.4");
    await done;
    const [visitor] = byTo("maria@example.com");
    expect(visitor.text).not.toContain("evil.example");
  });
});
