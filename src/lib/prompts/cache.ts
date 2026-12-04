import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { promptCache } from "@/db/schema";

/**
 * Forgets the site's written suggestions, so the next ones reflect new knowledge or rules.
 * Called when the owner's knowledge (a document, text or image) is learned, removed or excluded, when a
 * page is removed or excluded, and when settings (guardrails) are saved.
 */
export async function clearPromptCache(siteId: string): Promise<void> {
  await db.delete(promptCache).where(eq(promptCache.siteId, siteId));
}

/**
 * Forgets the suggestions written for one crawled page (every type and language), when the crawl finds its
 * text changed. A page's suggestion is written mostly from its own text; what it borrows from other pages is
 * refreshed by the cache's 7-day expiry. So a crawl that changes one page rewrites that page's suggestion
 * only, not every page's.
 */
export async function clearPagePrompts(siteId: string, url: string): Promise<void> {
  await db.delete(promptCache).where(and(eq(promptCache.siteId, siteId), eq(promptCache.urlKey, url)));
}
