import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { bookings, siteGreetings } from "@/db/schema";
import { GET as configGET } from "@/app/api/widget/config/route";
import { POST as bookingPOST } from "@/app/api/widget/booking/route";
import { POST as chatPOST } from "@/app/api/widget/chat/route";
import { POST as promptPOST } from "@/app/api/widget/prompt/route";
import { POST as subscribePOST } from "@/app/api/widget/subscribe/route";
import { POST as leadPOST } from "@/app/api/widget/lead/route";
import { setProviderForTests, type OutgoingEmail } from "@/lib/email/provider";
import { BOOKING_COPY } from "@/lib/copy/defaults";
import type { WidgetConfig } from "@/shared/widget-protocol";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite } from "../helpers/factories";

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

const ORIGIN = "https://example.com";
const get = (path: string) => new Request(`http://localhost:3000${path}`, { headers: { Origin: ORIGIN } });
const post = (path: string, body: unknown) =>
  new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { Origin: ORIGIN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

async function setup(purpose: "assistant" | "booking", over: Parameters<typeof makeSite>[1] = {}) {
  const account = await makeAccount({ plan: "starter" });
  return makeSite(account.id, {
    purpose,
    name: "Smile Dental",
    clinicPhone: "+30 210 000 0000",
    bookingsEmail: "desk@clinic.test",
    privacyUrl: "https://clinic.test/privacy",
    proactivity: "active",
    ...over,
  });
}
const cfg = async (key: string, q = "") =>
  (await (await configGET(get(`/api/widget/config?key=${key}${q}`))).json()) as WidgetConfig;
const bookingBody = (key: string) => ({
  key,
  sid: "sess-booking-1",
  name: "Maria",
  email: "maria@x.gr",
  phone: "+30 694 123 4567",
  bestTime: "",
  language: "en",
});

describe("booking config", () => {
  it("fills the booking block and switches off suggestions and email capture", async () => {
    const site = await setup("booking");
    const c = await cfg(site.publicKey);
    expect(c.booking).toEqual({
      strings: BOOKING_COPY.en,
      clinicName: "Smile Dental",
      clinicPhone: "+30 210 000 0000",
      privacyUrl: "https://clinic.test/privacy",
    });
    expect(c.proactivity).toBe("off");
    expect(c.emailCapture).toBe(false);
    expect(c.pausedKinds).toEqual([]);
    expect(c.greeting.message).toBe(BOOKING_COPY.en.intro);
  });

  it("speaks Greek for lang=el and prefers a custom greeting", async () => {
    const site = await setup("booking");
    const c = await cfg(site.publicKey, "&lang=el");
    expect(c.booking?.strings.intro).toBe(
      "Αφήστε τα στοιχεία σας και η ομάδα μας θα σας καλέσει για να κλείσετε ραντεβού.",
    );
    expect(c.booking?.strings.done).toBe("Το αίτημά σας στάλθηκε. Θα σας καλέσουμε σύντομα.");
    expect(c.greeting.message).toBe(c.booking?.strings.intro);
    await db.insert(siteGreetings).values({ siteId: site.id, language: "el", message: "Γεια σας από την κλινική" });
    expect((await cfg(site.publicKey, "&lang=el")).greeting.message).toBe("Γεια σας από την κλινική");
  });

  it("is null for an assistant site", async () => {
    const site = await setup("assistant");
    const c = await cfg(site.publicKey);
    expect(c.booking).toBeNull();
    expect(c.proactivity).toBe("active");
  });
});

describe("booking route", () => {
  it("201 and a saved row on a booking site, ignoring a test key", async () => {
    const site = await setup("booking");
    const res = await bookingPOST(post(`/api/widget/booking?key=${site.publicKey}`, { ...bookingBody(site.publicKey), test: "whatever" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(await db.select().from(bookings).where(eq(bookings.siteId, site.id))).toHaveLength(1);
  });

  it("409 on an assistant site, 400 on invalid input", async () => {
    const a = await setup("assistant");
    const res = await bookingPOST(post(`/api/widget/booking?key=${a.publicKey}`, bookingBody(a.publicKey)));
    expect(res.status).toBe(409);
    expect(await db.select().from(bookings)).toHaveLength(0);
    const b = await setup("booking");
    expect((await bookingPOST(post(`/api/widget/booking?key=${b.publicKey}`, { sid: "x" }))).status).toBe(400);
  });
});

describe("assistant endpoints on a booking site", () => {
  it("chat, prompt, subscribe and lead answer 409", async () => {
    const site = await setup("booking");
    const k = site.publicKey;
    const sid = "sess-booking-2";
    const cases: [typeof chatPOST, string, unknown][] = [
      [chatPOST, "chat", { sid, message: "hi", page: { url: "https://example.com/", title: "t" } }],
      [promptPOST, "prompt", { sid, page: { url: "https://example.com/", title: "t" }, intent: "browsing", confidence: 0.5 }],
      [subscribePOST, "subscribe", { sid, email: "a@b.co" }],
      [leadPOST, "lead", { sid, email: "a@b.co", message: "hi" }],
    ];
    for (const [handler, name, body] of cases) {
      const res = await handler(post(`/api/widget/${name}?key=${k}`, body));
      expect(res.status, name).toBe(409);
      expect(((await res.json()) as { error: string }).error).toBe("This site takes appointment requests only");
    }
  });
});
