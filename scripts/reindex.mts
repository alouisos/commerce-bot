/**
 * Rebuilds the search passages of what shops already have, after the way text is cut into passages changes
 * (src/lib/kb/chunk.ts). Documents and notes are read again from storage; pages are marked as changed and a
 * crawl is queued for the worker, which cuts them again. Images are left: their passage is one description.
 *
 *   cd /srv/concierge && npx tsx --tsconfig tsconfig.json scripts/reindex.mts [siteId]
 *
 * Without a site id, every site. Safe to run twice. While it runs a source is briefly "processing" and
 * not searched.
 */
export {};

try {
  process.loadEnvFile(process.env.ENV_FILE ?? ".env");
} catch {
  // no env file; rely on the process environment
}
const only = process.argv[2];
const { and, eq, inArray } = await import("drizzle-orm");
const { db } = await import("@/db/client");
const { kbSources, sites } = await import("@/db/schema");
const { ingestSource } = await import("@/lib/kb/ingest");
const { recrawlNow } = await import("@/lib/crawl/recrawl");

const all = await db.select({ id: sites.id, name: sites.name }).from(sites);
const chosen = only ? all.filter((s) => s.id === only) : all;
if (chosen.length === 0) {
  console.error(only ? `no site ${only}` : "no sites");
  process.exit(2);
}
for (const site of chosen) {
  const own = await db
    .select({ id: kbSources.id })
    .from(kbSources)
    .where(and(eq(kbSources.siteId, site.id), inArray(kbSources.kind, ["document", "text"]), eq(kbSources.status, "ready")));
  let failed = 0;
  for (const s of own) {
    await ingestSource(s.id);
    const [after] = await db.select({ status: kbSources.status }).from(kbSources).where(eq(kbSources.id, s.id));
    if (after?.status !== "ready") failed++;
  }
  const pages = await db
    .update(kbSources)
    .set({ contentHash: null })
    .where(and(eq(kbSources.siteId, site.id), eq(kbSources.kind, "page")))
    .returning({ id: kbSources.id });
  if (pages.length) await recrawlNow(site.id);
  console.log(`${site.name}: ${own.length} documents and notes read again (${failed} failed), ${pages.length} pages queued for a crawl`);
}
process.exit(0);
