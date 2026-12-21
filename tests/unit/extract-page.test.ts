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
  describe("a product's description, when the page has no product JSON-LD", () => {
    const shop = (body: string) =>
      extractPage(
        `<html><body><h1 class="product_title">Body Duo</h1>
          <p class="price"><del><span class="amount">68.00&euro;</span></del><span>Original price was: 68.00&euro;.</span>
            <ins><span class="amount">61.00&euro;</span></ins><span>The current price is: 61.00&euro;, for a limited time only.</span></p>
          <div class="woocommerce-product-rating">Rated 5.00 out of 5 based on 2 customer ratings, which is the highest rating there is.</div>
          ${body}
          <div id="reviews" class="woocommerce-Reviews"><h2>Reviews</h2>
            <p>Wonderful scent, and the lotion keeps my skin soft all day long. I would buy this set again.</p>
            <p class="woocommerce-verification-required">Only logged in customers who have purchased this product may leave a review.</p></div>
        </body></html>`,
        "https://s.test/product/body-duo",
      );

    it("is never taken from the reviews, the rating or the price", () => {
      const page = shop("");
      expect(page.product).toMatchObject({ name: "Body Duo", price: "61.00€", description: null });
      // The reviews stay in what the bot can read about the page.
      expect(page.text).toContain("Wonderful scent");
    });
    it("is a list with its lead-in, for a set that only says what it holds", () => {
      const page = shop("<div><p>The set includes:<br> •HAIR N BODY OIL 100ML<br> •BODY LOTION 250ML</p></div><p>Free shipping</p>");
      expect(page.product?.description).toBe("The set includes: HAIR N BODY OIL 100ML, BODY LOTION 250ML");
    });
    it("is the description tab's first paragraph, ahead of other text on the page", () => {
      const page = shop(`<div><p>Use whenever needed throughout the day or as an intensive treatment before bedtime, on clean lips.</p></div>
        <div id="tab-description" class="woocommerce-Tabs-panel--description"><h2>Description</h2>
          <p>Velvet Kiss is a rich daily lip butter that gives deep hydration, protection and a velvet feel from the first use.</p>
          <p>Shea butter and jojoba oil keep lips soft for hours, without a sticky finish at any point.</p></div>`);
      expect(page.product?.description).toBe(
        "Velvet Kiss is a rich daily lip butter that gives deep hydration, protection and a velvet feel from the first use.",
      );
    });
  });

  it("does not take a lone short note in the description tab for the description", () => {
    const tab = `<div id="tab-description"><h2>Description</h2><p>Not available for shipping to Cyprus</p></div>`;
    const page = (body: string) =>
      extractPage(`<html><body><h1 class="product_title">Trio</h1>${body}${tab}</body></html>`, "https://s.test/product/trio").product?.description;
    expect(page("<p>The set includes:<br>•1 SHAMPOO 250ML<br>•1 CONDITIONER 250ML</p>")).toBe("The set includes: 1 SHAMPOO 250ML, 1 CONDITIONER 250ML");
    expect(page("<p>Everything you need for healthy, radiant hair in one premium set. Perfect as a gift or a treat.</p>")).toBe(
      "Everything you need for healthy, radiant hair in one premium set. Perfect as a gift or a treat.",
    );
    expect(page("")).toBeNull();
  });

  it("joins a description tab that is only a list of what a kit holds", () => {
    const page = extractPage(
      `<html><body><h1 class="product_title">Rescue kit</h1><p class="price"><span class="amount">19.00&euro;</span></p>
        <div id="tab-description"><h2>Description</h2><p>Butter 15ml</p><p>Shampoo 15ml</p><p>Oil 5ml</p></div>
        <div id="reviews"><p>There are no reviews yet.</p></div></body></html>`,
      "https://s.test/product/rescue-kit",
    );
    expect(page.product?.description).toBe("Butter 15ml, Shampoo 15ml, Oil 5ml");
  });

  it("falls back to body and then returns empty text for empty pages", () => {
    expect(extractPage("<html><body><p>Hello there</p></body></html>", "https://s.test/").text).toBe("Hello there");
    expect(extractPage("<html><body><script>x()</script></body></html>", "https://s.test/").text).toBe("");
  });
});
