// Gmail and Yahoo ask senders for a DMARC record; without one a shop's emails are trusted less. We look it
// up and show the owner the record to add. A missing record never stops sending.
import { resolveTxt } from "node:dns/promises";
import { and, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { sites } from "@/db/schema";

export type DmarcStatus = "unknown" | "missing" | "present";

/** The record we suggest: report-free monitoring, which changes nothing about delivery until the owner tightens it. */
export const SUGGESTED_DMARC = "v=DMARC1; p=none;";

type Resolve = (name: string) => Promise<string[][]>;

const NOT_FOUND = new Set(["ENOTFOUND", "ENODATA", "ENOTDOMAIN"]);

/**
 * Whether the domain, or a parent of it (DMARC falls back to the organisational domain), publishes a DMARC
 * record. "unknown" when DNS can't answer, so a passing outage never shows a false warning.
 */
export async function lookupDmarc(domain: string, resolve: Resolve = resolveTxt): Promise<DmarcStatus> {
  const labels = domain.toLowerCase().replace(/\.$/, "").split(".");
  for (let i = 0; labels.length - i >= 2; i++) {
    let records: string[][];
    try {
      records = await resolve(`_dmarc.${labels.slice(i).join(".")}`);
    } catch (err) {
      if (NOT_FOUND.has((err as { code?: string }).code ?? "")) continue;
      return "unknown";
    }
    if (records.some((parts) => /^v=DMARC1\b/i.test(parts.join("").trim()))) return "present";
  }
  return "missing";
}

/** Looks the site's sending domain up and stores the answer (an "unknown" keeps the last known one). */
export async function checkDmarc(siteId: string, resolve?: Resolve, now: Date = new Date()): Promise<DmarcStatus | null> {
  const [site] = await db.select({ domain: sites.sendingDomain }).from(sites).where(eq(sites.id, siteId));
  if (!site?.domain) return null;
  const status = await lookupDmarc(site.domain, resolve);
  if (status !== "unknown") await db.update(sites).set({ dmarcStatus: status, dmarcCheckedAt: now }).where(eq(sites.id, siteId));
  return status;
}

/** Daily: every verified sending domain. */
export async function checkAllDmarc(resolve?: Resolve, now: Date = new Date()): Promise<number> {
  const rows = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(isNotNull(sites.sendingDomain), eq(sites.sendingDomainStatus, "verified")));
  let missing = 0;
  for (const { id } of rows) {
    try {
      if ((await checkDmarc(id, resolve, now)) === "missing") missing++;
    } catch (err) {
      console.error(`[dmarc] check failed for ${id}`, err);
    }
  }
  return missing;
}
