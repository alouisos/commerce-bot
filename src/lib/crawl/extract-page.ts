import * as cheerio from "cheerio";

export type ExtractedPage = {
  url: string;
  title: string;
  language: string | null;
  headings: string[];
  text: string;
  product: { name: string; price: string | null; currency: string | null; description: string | null } | null;
};

const STRIP = "script, style, noscript, nav, header, footer, aside, form, iframe, svg";
/**
 * Cookie-consent banners and other overlays. They sit in the page's HTML on every page, so left in they
 * fill the knowledge base with the same consent text and drown what the page is about.
 */
const OVERLAYS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[aria-modal="true"]',
  "a.skip-link",
  // Consent tools by name: Complianz, Cookiebot, OneTrust, CookieYes, iubenda, Didomi, Borlabs, Osano, Klaro, Termly.
  "#cmplz-cookiebanner-container, .cmplz-cookiebanner, #cmplz-manage-consent",
  "#CybotCookiebotDialog, #onetrust-consent-sdk, .cky-consent-container, #iubenda-cs-banner, #didomi-host",
  "#BorlabsCookieBox, .osano-cm-window, .klaro, #termly-code-snippet-support, #cookie-law-info-bar, #usercentrics-root",
  '[id*="cookie-banner" i], [class*="cookie-banner" i], [id*="cookiebanner" i], [class*="cookiebanner" i]',
  '[id*="cookie-consent" i], [class*="cookie-consent" i], [id*="cookie-notice" i], [class*="cookie-notice" i]',
  '[id*="consent-banner" i], [class*="consent-banner" i]',
].join(", ");
const BLOCKS = "p, div, li, h1, h2, h3, h4, h5, h6, br, tr, section, article, blockquote, pre, dt, dd, table";

function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function str(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function flatten(node: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(node)) return node.forEach((n) => flatten(n, out));
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  out.push(obj);
  if (obj["@graph"]) flatten(obj["@graph"], out);
}

function isProduct(o: Record<string, unknown>): boolean {
  const t = o["@type"];
  return t === "Product" || (Array.isArray(t) && t.includes("Product"));
}

function productFrom(nodes: Record<string, unknown>[]): ExtractedPage["product"] {
  const p = nodes.find(isProduct);
  const name = p && str(p.name);
  if (!p || !name) return null;
  const offers: Record<string, unknown>[] = [];
  flatten(p.offers, offers);
  let price: string | null = null;
  let currency: string | null = null;
  for (const o of offers) {
    const spec = o.priceSpecification as Record<string, unknown> | undefined;
    price = str(o.price) ?? str(o.lowPrice) ?? str(spec?.price);
    if (price) {
      currency = str(o.priceCurrency) ?? str(spec?.priceCurrency);
      break;
    }
  }
  return { name, price, currency, description: str(p.description) };
}

/** The first amount in a price block; a sale shows the old price struck out and the new one in <ins>. */
function shownPrice($: cheerio.CheerioAPI, block: ReturnType<cheerio.CheerioAPI>): string | null {
  const sale = block.find("ins").first();
  const amount = (sale.length ? sale : block).find(".woocommerce-Price-amount, .amount").first();
  return str(clean((amount.length ? amount : block).text()));
}

/**
 * A product page without product JSON-LD: WooCommerce's own markup (the product title heading and its
 * price block). Read before the page's chrome is stripped; the cart total in a header is not a price block.
 */
function productFromMarkup($: cheerio.CheerioAPI): ExtractedPage["product"] {
  const name = str(clean($("h1.product_title").first().text()));
  if (!name) return null;
  const block = $("p.price, .summary .price").first();
  return { name, price: block.length ? shownPrice($, block) : null, currency: null, description: null };
}

/** One or two sentences on what a product page sells, from its text: the first real paragraph. */
function firstParagraph(text: string): string | null {
  return text.split("\n").find((line) => line.length >= 80 && /[.!;·]/.test(line)) ?? null;
}

export function extractPage(html: string, url: string): ExtractedPage {
  const $ = cheerio.load(html);

  const nodes: Record<string, unknown>[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      flatten(JSON.parse($(el).text()), nodes);
    } catch {
      // ignore malformed JSON-LD
    }
  });
  let product = productFrom(nodes) ?? productFromMarkup($);

  const lang = $("html").attr("lang")?.trim().split(/[-_]/)[0]?.toLowerCase();
  const language = lang || null;
  const docTitle = clean($("head > title, title").first().text());

  $(STRIP).remove();
  $(OVERLAYS).remove();
  let root = $("main").first();
  if (!root.length) root = $("article").first();
  if (!root.length) root = $("body").first();
  if (!root.length) root = $("html").first();

  const headings = root
    .find("h1, h2, h3")
    .map((_, el) => clean($(el).text()))
    .get()
    .filter(Boolean)
    .slice(0, 30);

  root.find(BLOCKS).each((_, el) => {
    $(el).append("\n");
  });
  const text = root
    .text()
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (product && !product.description) product = { ...product, description: firstParagraph(text) };
  return { url, title: docTitle || headings[0] || "", language, headings, text, product };
}
