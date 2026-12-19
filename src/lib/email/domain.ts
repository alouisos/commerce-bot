// Sending domains: a shop sends only from its own website's domain, once the provider has verified it.
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { sites, type Account, type Site } from "@/db/schema";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { planStatus } from "@/lib/plans";
import { checkDmarc } from "./dmarc";
import { atMonthlyLimit } from "@/lib/usage/levels";
import { getMonthUsage } from "@/lib/usage/meter";
import {
  DomainExistsError,
  EmailNotConfiguredError,
  createDomain,
  deleteDomain,
  findDomain,
  getDomain,
  isDomainExistsMessage,
  verifyDomain,
  type DnsRecord,
} from "./provider";

export type DomainStatus = "none" | "pending" | "verified" | "failed";

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** The host a site's URL points at, without a leading "www.": the domain to suggest for sending. */
export function registrableHost(baseUrl: string): string {
  return new URL(baseUrl).hostname.replace(/^www\./, "");
}

async function loadSite(siteId: string): Promise<Site> {
  const [site] = await db.select().from(sites).where(eq(sites.id, siteId));
  if (!site) throw new NotFoundError("Site not found");
  return site;
}

export async function addSendingDomain(siteId: string, input: string): Promise<DnsRecord[]> {
  const site = await loadSite(siteId);
  const domain = input.trim().toLowerCase();
  if (!HOSTNAME.test(domain)) throw new ValidationError("Enter a domain like example.com (no https:// or path)");
  const host = new URL(site.baseUrl).hostname.toLowerCase();
  // The website's own host or a parent of it: a shop can't send as another brand.
  if (host !== domain && !host.endsWith(`.${domain}`)) throw new ValidationError("Use your website's own domain");
  let claimed: Claimed;
  try {
    claimed = await claimDomain(site, domain);
  } catch (err) {
    if (err instanceof EmailNotConfiguredError || err instanceof ValidationError) throw err;
    throw new ValidationError(`The email provider couldn't add ${domain}: ${(err as Error).message}`);
  }
  await db
    .update(sites)
    .set({ sendingDomain: domain, sendingDomainId: claimed.id, sendingDomainStatus: claimed.status, dmarcStatus: "unknown", dmarcCheckedAt: null })
    .where(eq(sites.id, siteId));
  // Switching to another domain: the one left behind goes, unless another site still uses it.
  if (site.sendingDomainId && site.sendingDomainId !== claimed.id) await releaseProviderDomain(site.sendingDomainId);
  return claimed.records;
}

type Claimed = { id: string; status: Exclude<DomainStatus, "none">; records: DnsRecord[] };

function domainExists(err: unknown): boolean {
  return err instanceof DomainExistsError || (err instanceof Error && isDomainExistsMessage(err.message));
}

/**
 * The provider domain this site will send from. The provider account is shared by every Concierge account, and
 * matching the site's own website host proves nothing about who controls the domain's DNS. So a domain the
 * provider already has is reused only by the account whose site already uses it. One no site uses (left behind
 * by an earlier removal) is deleted and added again, with new keys, so whoever adds it now has to prove control
 * of its DNS.
 */
async function claimDomain(site: Site, domain: string): Promise<Claimed> {
  try {
    const created = await createDomain(domain);
    return { id: created.id, status: "pending", records: created.records };
  } catch (err) {
    if (!domainExists(err)) throw err;
  }
  const existing = await findDomain(domain);
  if (!existing) {
    throw new ValidationError(
      `${domain} is registered with another email provider account. Remove it there first, or contact support.`,
    );
  }
  const users = await db
    .select({ accountId: sites.accountId })
    .from(sites)
    .where(eq(sites.sendingDomainId, existing.id));
  if (users.some((u) => u.accountId !== site.accountId)) {
    throw new ValidationError(`${domain} is already used by another Concierge account.`);
  }
  if (users.length > 0) return { id: existing.id, status: mapStatus(existing.status), records: existing.records };
  await deleteDomain(existing.id);
  const created = await createDomain(domain);
  return { id: created.id, status: "pending", records: created.records };
}

/** Deletes a domain at the provider once no site uses it. Best effort: a later add cleans up what's left. */
async function releaseProviderDomain(id: string): Promise<void> {
  const [stillUsed] = await db.select({ id: sites.id }).from(sites).where(eq(sites.sendingDomainId, id)).limit(1);
  if (stillUsed) return;
  try {
    await deleteDomain(id);
  } catch (err) {
    if (err instanceof EmailNotConfiguredError) return;
    console.warn(`[email] couldn't delete sending domain ${id} at the provider: ${(err as Error).message}`);
  }
}

function mapStatus(remote: string): Exclude<DomainStatus, "none"> {
  if (remote === "verified") return "verified";
  if (remote === "failed") return "failed";
  return "pending";
}

/** Asks the provider to check the DNS records again, and stores what it reports. */
export async function refreshSendingDomain(siteId: string): Promise<{ status: DomainStatus; records: DnsRecord[] }> {
  const site = await loadSite(siteId);
  if (!site.sendingDomainId) return { status: "none", records: [] };
  let remote;
  try {
    await verifyDomain(site.sendingDomainId);
    remote = await getDomain(site.sendingDomainId);
  } catch (err) {
    if (err instanceof EmailNotConfiguredError) throw err;
    throw new ValidationError(`The email provider couldn't check ${site.sendingDomain}: ${(err as Error).message}`);
  }
  const status = mapStatus(remote.status);
  await db.update(sites).set({ sendingDomainStatus: status }).where(eq(sites.id, siteId));
  // Not the provider's job: a DNS lookup of our own, which never fails the refresh.
  if (status === "verified") await checkDmarc(siteId).catch((err) => console.error("dmarc check failed", { siteId }, err));
  return { status, records: remote.records };
}

/** The DNS records to show for a domain still being set up; empty when the provider can't be reached. */
export async function sendingDomainRecords(site: Pick<Site, "sendingDomainId">): Promise<DnsRecord[]> {
  if (!site.sendingDomainId) return [];
  try {
    return (await getDomain(site.sendingDomainId)).records;
  } catch {
    return [];
  }
}

/** Clears the site's domain, and deletes it at the provider when no other site uses it. */
export async function removeSendingDomain(siteId: string): Promise<void> {
  const [site] = await db.select({ sendingDomainId: sites.sendingDomainId }).from(sites).where(eq(sites.id, siteId));
  await db
    .update(sites)
    .set({ sendingDomain: null, sendingDomainId: null, sendingDomainStatus: "none", dmarcStatus: "unknown", dmarcCheckedAt: null })
    .where(eq(sites.id, siteId));
  if (site?.sendingDomainId) await releaseProviderDomain(site.sendingDomainId);
}

/** A verified domain, a plan that's still active, and emails left this month. */
export async function canSendEmail(
  site: Pick<Site, "sendingDomain" | "sendingDomainStatus" | "emailPausedAt">,
  account: Account,
  now: Date = new Date(),
): Promise<boolean> {
  if (!site.sendingDomain || site.sendingDomainStatus !== "verified") return false;
  // Paused for a high bounce or complaint rate (src/lib/email/reputation.ts).
  if (site.emailPausedAt) return false;
  const status = planStatus(account, now);
  if (status.expired) return false;
  const { emails } = await getMonthUsage(account.id, now);
  return emails < status.limits.emailsPerMonth;
}

/** Whether to offer emails or write new ones: sendable, and this month's conversations and emails aren't used up. */
export async function canDraftEmail(
  site: Pick<Site, "sendingDomain" | "sendingDomainStatus" | "emailPausedAt">,
  account: Account,
  now: Date = new Date(),
): Promise<boolean> {
  return (await canSendEmail(site, account, now)) && !(await atMonthlyLimit(account, now));
}

/** `{local}@{domain}` for a verified site, with the shop's name in front. */
export function fromAddress(site: Pick<Site, "name" | "emailFromName" | "emailFromLocal" | "sendingDomain">): string {
  const name = (site.emailFromName || site.name).replace(/["<>\r\n]/g, "").trim();
  return `"${name}" <${site.emailFromLocal}@${site.sendingDomain}>`;
}

/**
 * Whether to offer the email card and accept a subscription: the site asks for emails, and its own
 * sending domain is verified, the plan is active and this month's emails and conversations aren't used up.
 */
export async function canOfferEmail(
  site: Pick<Site, "emailAsk" | "sendingDomain" | "sendingDomainStatus" | "emailPausedAt">,
  account: Account,
  now: Date = new Date(),
): Promise<boolean> {
  return site.emailAsk && (await canDraftEmail(site, account, now));
}
