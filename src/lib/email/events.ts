// The provider's delivery events (Resend webhooks): a hard bounce or a spam complaint means that site
// never emails the address again, and counts towards the site's reputation.
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { buyerEmails, buyers, contacts, emailMessages, emailSends } from "@/db/schema";
import { suppress } from "@/lib/buyers/suppression";
import { checkReputation } from "./reputation";

/** Svix (which Resend uses) rejects messages older or newer than 5 minutes: a captured one can't be replayed. */
const TOLERANCE_S = 5 * 60;

/**
 * Checks a webhook's Svix signature: HMAC-SHA256 over "id.timestamp.body" with the secret after "whsec_",
 * base64-decoded. The header can carry several space-separated "v1,<signature>" entries (key rotation).
 */
export function verifyWebhook(
  body: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  secret: string,
  now: Date = new Date(),
): boolean {
  const { id, timestamp, signature } = headers;
  if (!id || !timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(now.getTime() / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest();
  return signature.split(" ").some((entry) => {
    const [version, sig] = entry.split(",");
    if (version !== "v1" || !sig) return false;
    const given = Buffer.from(sig, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

export type ProviderEvent = {
  type?: unknown;
  data?: { email_id?: unknown; to?: unknown; bounce?: { type?: unknown } };
};

/** The site that sent a provider email: from the send log, or from the stored message for older sends. */
async function siteOf(providerId: string): Promise<string | null> {
  for (const table of [emailSends, emailMessages, buyerEmails]) {
    const [row] = await db.select({ siteId: table.siteId }).from(table).where(eq(table.providerId, providerId));
    if (row) return row.siteId;
  }
  return null;
}

/** Drops whatever is queued for the address on the site; a complaint also unsubscribes it from both tracks. */
async function stopEmailing(siteId: string, email: string, outcome: "bounced" | "complained", now: Date) {
  await db.transaction(async (tx) => {
    await suppress(siteId, email, outcome, tx);
    const [contact] = await tx
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.siteId, siteId), eq(contacts.email, email)));
    if (contact) {
      await tx
        .update(emailMessages)
        .set({ status: "discarded", updatedAt: now })
        .where(and(eq(emailMessages.contactId, contact.id), inArray(emailMessages.status, ["draft", "approved"])));
      if (outcome === "complained") {
        await tx
          .update(contacts)
          .set({ status: "unsubscribed", unsubscribedAt: now })
          .where(and(eq(contacts.id, contact.id), inArray(contacts.status, ["pending", "subscribed"])));
      }
    }
    const [buyer] = await tx
      .select({ id: buyers.id })
      .from(buyers)
      .where(and(eq(buyers.siteId, siteId), eq(buyers.email, email)));
    if (buyer) {
      await tx
        .update(buyerEmails)
        .set({ status: "discarded", updatedAt: now })
        .where(and(eq(buyerEmails.buyerId, buyer.id), inArray(buyerEmails.status, ["scheduled", "draft", "approved"])));
      if (outcome === "complained") {
        await tx.update(buyers).set({ status: "unsubscribed" }).where(and(eq(buyers.id, buyer.id), eq(buyers.status, "subscribed")));
      }
    }
  });
}

/**
 * Handles one verified event. Only hard bounces and complaints act; everything else (and an email no site
 * sent, such as the platform's own) is ignored. Safe to receive twice.
 */
export async function handleProviderEvent(event: ProviderEvent, now: Date = new Date()): Promise<"handled" | "ignored"> {
  const outcome =
    event.type === "email.complained"
      ? "complained"
      : event.type === "email.bounced" && event.data?.bounce?.type === "Permanent"
        ? "bounced"
        : null;
  const providerId = event.data?.email_id;
  const to = Array.isArray(event.data?.to) ? event.data.to : [];
  if (!outcome || typeof providerId !== "string" || !providerId) return "ignored";
  const siteId = await siteOf(providerId);
  if (!siteId) return "ignored";

  // A complaint after a bounce report (or a repeated event) keeps the stronger signal, set once.
  await db
    .update(emailSends)
    .set({ outcome, outcomeAt: now })
    .where(
      and(
        eq(emailSends.providerId, providerId),
        outcome === "complained" ? undefined : isNull(emailSends.outcome),
      ),
    );
  for (const address of to) {
    if (typeof address !== "string") continue;
    const email = (address.match(/<([^>]+)>/)?.[1] ?? address).trim().toLowerCase();
    if (email.includes("@")) await stopEmailing(siteId, email, outcome, now);
  }
  await checkReputation(siteId, now);
  return "handled";
}
