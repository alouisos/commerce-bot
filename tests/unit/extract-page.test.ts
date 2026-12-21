import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPage } from "@/lib/crawl/extract-page";

const html = (n: string) => readFileSync(`tests/fixtures/crawl/${n}`, "utf8");

describe("extractPage", () => {
  it("reads Yoast-style JSON-LD product data and strips chrome", () => {
    const p = extractPage(html("product-argan.html"), "https://shop.test/product/argan/");
    expect(p.product).toEqual({ name: "Argan Leave-In", price: "24.90", currency: "EUR", description: expect.any(String) });
    expect(p.title).toBe("Argan Leave-In");
    expect(p.text).toContain("Detangles and adds shine");
    expect(p.text).not.toContain("Footer menu text");
    expect(p.text).not.toContain("Menu stuff");
    expect(p.headings).toEqual(["Argan Leave-In", "How to use"]);
  });
  it("detects language", () => {
    expect(extractPage(html("el.html"), "https://shop.test/el/").language).toBe("el");
    expect(extractPage(html("ingredients.html"), "https://shop.test/ingredients/").language).toBe("en");
  });
  it("handles top-level, array and lowPrice product forms", () => {
    const wrap = (j: string) => `<html><head><script type="application/ld+json">${j}</script></head><body><p>x</p></body></html>`;
    const a = extractPage(wrap('{"@type":"Product","name":"A","offers":{"lowPrice":"5","priceCurrency":"USD"}}'), "https://s.test/a");
    expect(a.product).toMatchObject({ name: "A", price: "5", currency: "USD" });
    const b = extractPage(wrap('[{"@type":"Thing"},{"@type":["Product"],"name":"B"}]'), "https://s.test/b");
    expect(b.product).toMatchObject({ name: "B", price: null, currency: null });
    expect(extractPage(wrap("{not json"), "https://s.test/c").product).toBeNull();
  });
  it("leaves out cookie-consent banners, dialogs and the skip link, and keeps a cookie policy's own text", () => {
    const page = `<html><body>
      <a class="skip-link screen-reader-text" href="#content">Skip to content</a>
      <div id="content"><h1>Leave-In Spray</h1><p>Reduces frizz every day.</p></div>
      <div id="cmplz-cookiebanner-container"><div class="cmplz-cookiebanner" role="dialog" aria-modal="true">
        <div class="cmplz-message">We use cookies to store device information.</div><button>Accept</button></div></div>
      <div id="cmplz-manage-consent" data-nosnippet="true"><button>Manage consent</button></div>
      <div class="site-Cookie-Banner"><p>This site uses cookies</p></div>
      <div role="dialog" class="newsletter-popup"><p>Join our newsletter</p></div>
    </body></html>`;
    expect(extractPage(page, "https://s.test/p").text).toBe("Leave-In Spray\nReduces frizz every day.");
    const policy = `<html><body><div id="cmplz-document" class="cookie-policy"><h1>Cookie Policy</h1><p>We set two cookies.</p></div>
      <div id="CybotCookiebotDialog"><p>Allow all cookies?</p></div></body></html>`;
    expect(extractPage(policy, "https://s.test/cookie-policy").text).toBe("Cookie Policy\nWe set two cookies.");
  });
  it("reads a WooCommerce product page that has no product JSON-LD: name, shown price and first paragraph", () => {
    const page = `<html lang="el"><body class="single-product">
      <header><a class="cart"><span class="woocommerce-Price-amount amount"><bdi>0.00<span>&euro;</span></bdi></span></a></header>
      <h1 class="product_title entry-title">Leave-In Spray</h1>
      <p class="price"><del><span class="woocommerce-Price-amount amount"><bdi>49.00<span>&euro;</span></bdi></span></del>
        <ins><span class="woocommerce-Price-amount amount"><bdi>43.00<span>&euro;</span></bdi></span></ins></p>
      <div><a>How it works</a></div>
      <div>This serum gives complete care, protecting your hair from daily stress and from the heat of styling tools.</div>
    </body></html>`;
    const p = extractPage(page, "https://s.test/product/leave-in");
    expect(p.language).toBe("el");
    expect(p.product).toEqual({
      name: "Leave-In Spray",
      price: "43.00€",
      currency: null,
      description: "This serum gives complete care, protecting your hair from daily stress and from the heat of styling tools.",
    });
    expect(extractPage("<html><body><h1>About us</h1><p>We sell things.</p></body></html>", "https://s.test/about").product).toBeNull();
  });
  it("falls back to body and then returns empty text for empty pages", () => {
    expect(extractPage("<html><body><p>Hello there</p></body></html>", "https://s.test/").text).toBe("Hello there");
    expect(extractPage("<html><body><script>x()</script></body></html>", "https://s.test/").text).toBe("");
  });
});
