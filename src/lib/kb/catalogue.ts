import { and, asc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db/client";
import { kbSources } from "@/db/schema";

/** A shop with more products than this gets no list: it would crowd the prompt, and search finds products there. */
export const CATALOGUE_MAX_PRODUCTS = 80;

export type CatalogueProduct = { name: string; price: string | null; summary: string | null; url: string; language: string | null };

/**
 * One line per product, in the language of the page the visitor is on when the shop has its products in
 * it (else every product page), without the same product twice. Null when there is nothing to list or
 * too much.
 */
export function catalogueText(products: CatalogueProduct[], language: string | null): string | null {
  const inLanguage = language ? products.filter((p) => p.language === language) : [];
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const p of inLanguage.length > 0 ? inLanguage : products) {
    const key = p.name.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- [${p.name}](${p.url})${p.price ? ` ${p.price}` : ""}${p.summary ? `: ${p.summary}` : ""}`);
  }
  if (lines.length === 0 || lines.length > CATALOGUE_MAX_PRODUCTS) return null;
  return lines.join("\n");
}

/** The site's product list for the chat prompt: every crawled product page that is ready and not excluded. */
export async function productCatalogue(siteId: string, language: string | null): Promise<string | null> {
  const rows = await db
    .select({ name: kbSources.productName, price: kbSources.productPrice, summary: kbSources.productSummary, url: kbSources.url, language: kbSources.language })
    .from(kbSources)
    .where(and(eq(kbSources.siteId, siteId), eq(kbSources.kind, "page"), eq(kbSources.status, "ready"), eq(kbSources.excluded, false), isNotNull(kbSources.productName)))
    .orderBy(asc(kbSources.productName), asc(kbSources.url))
    // Twice the cap covers a shop with its products in two languages; past that there is no list anyway.
    .limit(CATALOGUE_MAX_PRODUCTS * 4 + 1);
  return catalogueText(rows.flatMap((r) => (r.name && r.url ? [{ ...r, name: r.name, url: r.url }] : [])), language);
}
