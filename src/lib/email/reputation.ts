// Every shop sends through one provider account, so one shop's bad list can hurt every other shop's
// delivery. A shop whose bounce or complaint rate gets too high stops sending until a platform owner
// resumes it.
import { and, count, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { emailSends, sites } from "@/db/schema";
import { sendEmail } from "@/lib/email";
import { env } from "@/lib/env";
import { ownerEmails } from "@/lib/leads";
import { appBaseUrl } from "@/lib/widget/config";

const D = 86400_000;
export const REPUTATION_WINDOW_DAYS = 30;
/** Hard bounces: providers start to worry around 4%. At least 3 of them in 20 sends, so a typo or two never pauses a shop. */
export const BOUNCE_RATE_LIMIT = 0.04;
export const BOUNCE_MIN_SENDS = 20;
export const BOUNCE_MIN = 3;
/** Spam complaints: Gmail's line is 0.3%, its target under 0.1%. One complaint alone never pauses. */
export const COMPLAINT_RATE_LIMIT = 0.001;
export const COMPLAINT_MIN = 2;

export type Reputation = { sends: number; bounces: number; complaints: number };

export async function siteReputation(siteId: string, now: Date = new Date()): Promise<Reputation> {
  const [site] = await db.select({ resumedAt: sites.emailResumedAt }).from(sites).where(eq(sites.id, siteId));
  const windowStart = now.getTime() - REPUTATION_WINDOW_DAYS * D;
  const since = new Date(Math.max(windowStart, site?.resumedAt?.getTime() ?? 0));
  const [row] = await db
    .select({
      sends: count(),
      bounces: sql<number>`count(*) filter (where ${emailSends.outcome} = 'bounced')`.mapWith(Number),
      complaints: sql<number>`count(*) filter (where ${emailSends.outcome} = 'complained')`.mapWith(Number),
    })
    .from(emailSends)
    .where(and(eq(emailSends.siteId, siteId), gte(emailSends.sentAt, since)));
  return { sends: row?.sends ?? 0, bounces: row?.bounces ?? 0, complaints: row?.complaints ?? 0 };
}

const pct = (n: number, of: number) => `${((n / of) * 100).toFixed(1)}%`;

/** Why the site should stop sending, or null when its rates are fine. */
export function pauseReason(r: Reputation): string | null {
  if (r.sends === 0) return null;
  if (r.complaints >= COMPLAINT_MIN && r.complaints / r.sends > COMPLAINT_RATE_LIMIT) {
    return `${r.complaints} spam complaints in ${r.sends} emails (${pct(r.complaints, r.sends)}) in the last ${REPUTATION_WINDOW_DAYS} days`;
  }
  if (r.sends >= BOUNCE_MIN_SENDS && r.bounces >= BOUNCE_MIN && r.bounces / r.sends > BOUNCE_RATE_LIMIT) {
    return `${r.bounces} bounced addresses in ${r.sends} emails (${pct(r.bounces, r.sends)}) in the last ${REPUTATION_WINDOW_DAYS} days`;
  }
  return null;
}

/** Pauses the site when its rates are too high, and tells its owners and the platform owners once. */
export async function checkReputation(siteId: string, now: Date = new Date()): Promise<boolean> {
  const reason = pauseReason(await siteReputation(siteId, now));
  if (!reason) return false;
  const [paused] = await db
    .update(sites)
    .set({ emailPausedAt: now, emailPauseReason: reason })
    .where(and(eq(sites.id, siteId), isNull(sites.emailPausedAt)))
    .returning({ id: sites.id, name: sites.name, accountId: sites.accountId });
  if (!paused) return false;
  console.warn(`[email] paused site ${siteId}: ${reason}`);
  await notifyPaused(paused, reason).catch((err) => console.error("pause notification failed", { siteId }, err));
  return true;
}

async function notifyPaused(site: { id: string; name: string; accountId: string }, reason: string): Promise<void> {
  const ownerText = [
    `We've paused the emails ${site.name} sends to customers: ${reason}.`,
    "",
    "Sending more to addresses that bounce or complain would hurt your emails' delivery, and other shops' too.",
    "Nothing is lost: drafts and scheduled emails wait. We'll look at it with you and resume sending.",
    "",
    `Your email settings: ${appBaseUrl()}/app/sites/${site.id}/settings`,
  ].join("\n");
  for (const to of await ownerEmails(site.accountId)) {
    await sendEmail({ to, subject: `Emails from ${site.name} are paused`, text: ownerText });
  }
  const ownerPage = `${appBaseUrl()}/owner/accounts/${site.accountId}`;
  for (const to of env.PLATFORM_OWNER_EMAILS) {
    await sendEmail({
      to,
      subject: `Paused emails of ${site.name}`,
      text: `${site.name}: ${reason}.\n\nResume it from ${ownerPage}`,
    });
  }
}

/** A platform owner's decision: the site sends again, and only what it sends from now on counts. */
export async function resumeSending(siteId: string, now: Date = new Date()): Promise<void> {
  await db
    .update(sites)
    .set({ emailPausedAt: null, emailPauseReason: null, emailResumedAt: now })
    .where(eq(sites.id, siteId));
}
