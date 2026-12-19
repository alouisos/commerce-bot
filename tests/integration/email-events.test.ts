import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { buyerEmails, buyerOrders, buyers, contacts, emailMessages, emailSends, emailSuppressions, sites } from "@/db/schema";
import { POST } from "@/app/api/email/events/route";
import { emailHash, isSuppressed } from "@/lib/buyers/suppression";
import { subscribe } from "@/lib/email/contacts";
import { canSendEmail } from "@/lib/email/domain";
import { handleProviderEvent } from "@/lib/email/events";
import { setProviderForTests, type OutgoingEmail } from "@/lib/email/provider";
import { resumeSending, siteReputation } from "@/lib/email/reputation";
import { sendSiteMail } from "@/lib/email/send";
import { TEST_WEBHOOK_SECRET } from "../test-env";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";

const NOW = new Date("2026-12-19T10:00:00Z");
let sent: OutgoingEmail[] = [];

beforeEach(async () => {
  await resetDb();
  sent = [];
  setProviderForTests({
    send: async (m) => {
      sent.push(m);
      return { id: `re_${sent.length}` };
    },
  });
});
afterEach(() => setProviderForTests(null));

async function setup() {
  const account = await makeAccount({ plan: "starter" });
  const owner = await makeUser("owner@shop.test");
  await makeMembership(account.id, owner.id);
  const site = await makeSite(account.id, {
    name: "Milian Jo",
    baseUrl: "https://milianjo.com",
    sendingDomain: "milianjo.com",
    sendingDomainStatus: "verified",
  });
  const [contact] = await db
    .insert(contacts)
    .values({
      siteId: site.id,
      email: "maria@example.com",
      language: "en",
      status: "subscribed",
      consentText: "x",
      consentLanguage: "en",
      consentedAt: NOW,
      confirmedAt: NOW,
      token: "t".repeat(43),
      ref: "r".repeat(22),
    })
    .returning();
  const [draft] = await db
    .insert(emailMessages)
    .values({ siteId: site.id, contactId: contact.id, step: 2, status: "approved", subject: "s", body: "b", language: "en", scheduledFor: NOW })
    .returning();
  return { account, site, contact, draft };
}

/** Sends one logged email from the site to the address, as the follow-up track would. */
async function sendTo(siteId: string, to: string, at = NOW) {
  const { id } = await sendSiteMail(siteId, "chat", { from: "x@milianjo.com", to, subject: "s", text: "t" }, at);
  return id!;
}

const bounce = (id: string, to: string, type = "Permanent") => ({
  type: "email.bounced",
  data: { email_id: id, to: [to], bounce: { type, subType: "General", message: "no mailbox" } },
});
const complaint = (id: string, to: string) => ({ type: "email.complained", data: { email_id: id, to: [to] } });

describe("the send log", () => {
  it("records each site email with its provider id and no address", async () => {
    const { site } = await setup();
    const id = await sendTo(site.id, "maria@example.com");
    const [row] = await db.select().from(emailSends);
    expect(row).toMatchObject({ siteId: site.id, kind: "chat", providerId: id, outcome: null });
    expect(JSON.stringify(row)).not.toContain("maria");
  });

  it("logs the confirmation email of a new subscription", async () => {
    const { site, account } = await setup();
    await subscribe({ ...site, account }, { sid: "sid-12345678", cid: null, email: "new@example.com", language: "en" }, NOW);
    expect(sent).toHaveLength(1);
    expect(await db.select({ kind: emailSends.kind }).from(emailSends)).toEqual([{ kind: "confirm" }]);
  });
});

describe("handleProviderEvent", () => {
  it("a hard bounce suppresses the address, drops queued emails and marks the send", async () => {
    const { site, draft } = await setup();
    const id = await sendTo(site.id, "maria@example.com");
    expect(await handleProviderEvent(bounce(id, "Maria <Maria@Example.com>"), NOW)).toBe("handled");
    expect(await isSuppressed(site.id, "maria@example.com")).toBe(true);
    const [m] = await db.select().from(emailMessages).where(eq(emailMessages.id, draft.id));
    expect(m.status).toBe("discarded");
    const [s] = await db.select().from(emailSends);
    expect(s).toMatchObject({ outcome: "bounced" });
    const [sup] = await db.select().from(emailSuppressions);
    expect(sup).toMatchObject({ reason: "bounced", emailHash: emailHash("maria@example.com") });
  });

  it("ignores soft bounces, other events and emails no site sent", async () => {
    const { site } = await setup();
    const id = await sendTo(site.id, "maria@example.com");
    expect(await handleProviderEvent(bounce(id, "maria@example.com", "Transient"), NOW)).toBe("ignored");
    expect(await handleProviderEvent({ type: "email.delivered", data: { email_id: id, to: ["maria@example.com"] } }, NOW)).toBe("ignored");
    expect(await handleProviderEvent(bounce("re_unknown", "maria@example.com"), NOW)).toBe("ignored");
    expect(await isSuppressed(site.id, "maria@example.com")).toBe(false);
  });

  it("a complaint unsubscribes the person from both tracks", async () => {
    const { site, contact } = await setup();
    const [buyer] = await db
      .insert(buyers)
      .values({ siteId: site.id, email: "maria@example.com", status: "subscribed", token: "b".repeat(43), ref: "c".repeat(22) })
      .returning();
    const [order] = await db
      .insert(buyerOrders)
      .values({ siteId: site.id, buyerId: buyer.id, externalId: "1", orderedAt: NOW, items: [] })
      .returning();
    await db.insert(buyerEmails).values({ siteId: site.id, buyerId: buyer.id, orderId: order.id, step: 1, status: "scheduled", language: "en", scheduledFor: NOW });
    const id = await sendTo(site.id, "maria@example.com");
    await handleProviderEvent(complaint(id, "maria@example.com"), NOW);
    const [c] = await db.select().from(contacts).where(eq(contacts.id, contact.id));
    expect(c.status).toBe("unsubscribed");
    const [b] = await db.select().from(buyers).where(eq(buyers.id, buyer.id));
    expect(b.status).toBe("unsubscribed");
    const [be] = await db.select().from(buyerEmails);
    expect(be.status).toBe("discarded");
  });

  it("finds the site of an email sent before the send log existed", async () => {
    const { site, contact } = await setup();
    await db.insert(emailMessages).values({ siteId: site.id, contactId: contact.id, step: 1, status: "sent", subject: "s", body: "b", language: "en", scheduledFor: NOW, providerId: "re_old" });
    expect(await handleProviderEvent(bounce("re_old", "maria@example.com"), NOW)).toBe("handled");
    expect(await isSuppressed(site.id, "maria@example.com")).toBe(true);
  });

  it("a bounced address gets no confirmation email when typed in again", async () => {
    const { site, account } = await setup();
    const id = await sendTo(site.id, "gone@example.com");
    await handleProviderEvent(bounce(id, "gone@example.com"), NOW);
    sent = [];
    await subscribe({ ...site, account }, { sid: "sid-12345678", cid: null, email: "gone@example.com", language: "en" }, NOW);
    expect(sent).toHaveLength(0);
    expect(await db.select().from(contacts).where(eq(contacts.email, "gone@example.com"))).toHaveLength(0);
  });
});

describe("reputation", () => {
  it("pauses the site past the bounce limit, tells its owner once, and stops every send", async () => {
    const { site, account } = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await sendTo(site.id, `p${i}@example.com`));
    for (let i = 0; i < 2; i++) await handleProviderEvent(bounce(ids[i], `p${i}@example.com`), NOW);
    expect((await db.select().from(sites).where(eq(sites.id, site.id)))[0].emailPausedAt).toBeNull();
    sent = [];
    await handleProviderEvent(bounce(ids[2], "p2@example.com"), NOW);
    await handleProviderEvent(bounce(ids[3], "p3@example.com"), NOW);
    expect(await siteReputation(site.id, NOW)).toEqual({ sends: 20, bounces: 4, complaints: 0 });
    // 3 of 20 is 15%: paused at the third bounce. The owner hears once (EMAIL_FROM unset: logged, not sent).
    const [paused] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(paused.emailPausedAt).toEqual(NOW);
    expect(paused.emailPauseReason).toMatch(/3 bounced addresses in 20 emails/);
    expect(await canSendEmail(paused, account, NOW)).toBe(false);

    await resumeSending(site.id, new Date(NOW.getTime() + 1000));
    const [resumed] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(resumed.emailPausedAt).toBeNull();
    expect(await canSendEmail(resumed, account, NOW)).toBe(true);
    // Only what's sent after the resume counts.
    expect(await siteReputation(site.id, new Date(NOW.getTime() + 2000))).toEqual({ sends: 0, bounces: 0, complaints: 0 });
  });
});

describe("POST /api/email/events", () => {
  const signed = (body: string, t = String(Math.floor(Date.now() / 1000))) => {
    const sig = createHmac("sha256", Buffer.from(TEST_WEBHOOK_SECRET.replace("whsec_", ""), "base64"))
      .update(`msg_1.${t}.${body}`)
      .digest("base64");
    return new Request("http://localhost/api/email/events", {
      method: "POST",
      body,
      headers: { "svix-id": "msg_1", "svix-timestamp": t, "svix-signature": `v1,${sig}` },
    });
  };

  it("handles a signed event and refuses an unsigned one", async () => {
    const { site } = await setup();
    const id = await sendTo(site.id, "maria@example.com");
    const body = JSON.stringify(bounce(id, "maria@example.com"));
    const forged = new Request("http://localhost/api/email/events", { method: "POST", body, headers: { "svix-id": "x", "svix-timestamp": "1", "svix-signature": "v1,AAAA" } });
    expect((await POST(forged)).status).toBe(401);
    expect(await isSuppressed(site.id, "maria@example.com")).toBe(false);
    expect((await POST(signed(body))).status).toBe(200);
    expect(await isSuppressed(site.id, "maria@example.com")).toBe(true);
  });
});
