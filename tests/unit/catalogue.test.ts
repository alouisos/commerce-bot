import { describe, expect, it } from "vitest";
import { pageFacts } from "@/lib/crawl/crawl-site";
import { CATALOGUE_MAX_PRODUCTS, catalogueText, type CatalogueProduct } from "@/lib/kb/catalogue";

const product = (name: string, language: string | null, extra: Partial<CatalogueProduct> = {}): CatalogueProduct => ({
  name,
  price: "10.00€",
  summary: `About ${name}.`,
  url: `https://shop.example/${language ?? "x"}/${name.toLowerCase()}`,
  language,
  ...extra,
});

describe("catalogueText", () => {
  it("lists each product once, in the language of the page the visitor is on", () => {
    const all = [product("Butter", "el"), product("Butter", "en"), product("Shampoo", "el"), product("Shampoo", "en")];
    expect(catalogueText(all, "en")).toBe(
      "- [Butter](https://shop.example/en/butter) 10.00€: About Butter.\n- [Shampoo](https://shop.example/en/shampoo) 10.00€: About Shampoo.",
    );
    expect(catalogueText(all, "el")).toContain("https://shop.example/el/butter");
  });

  it("uses every product page when none is in that language, and leaves out a missing price or summary", () => {
    const all = [product("Butter", "el", { price: null }), product("butter ", "el"), product("Oil", null, { summary: null })];
    expect(catalogueText(all, "de")).toBe("- [Butter](https://shop.example/el/butter): About Butter.\n- [Oil](https://shop.example/x/oil) 10.00€");
    expect(catalogueText(all, null)).toBe(catalogueText(all, "de"));
  });

  it("is nothing for a shop without product pages, or with too many to list", () => {
    expect(catalogueText([], "en")).toBeNull();
    const many = Array.from({ length: CATALOGUE_MAX_PRODUCTS + 1 }, (_, i) => product(`P${i}`, "en"));
    expect(catalogueText(many, "en")).toBeNull();
    expect(catalogueText(many.slice(1), "en")).not.toBeNull();
  });
});

describe("pageFacts", () => {
  const page = { url: "https://s.test/p", title: "P", language: "el", headings: [], text: "t" };
  it("keeps a product page's name, price and a short plain summary", () => {
    const long = `<p>Nourishes   deeply.</p> ${"word ".repeat(60)}`;
    const facts = pageFacts({ ...page, product: { name: "Butter", price: "65.00", currency: "EUR", description: long } });
    expect(facts).toMatchObject({ language: "el", productName: "Butter", productPrice: "65.00 EUR" });
    expect(facts.productSummary!.startsWith("Nourishes deeply. word")).toBe(true);
    expect(facts.productSummary!.length).toBeLessThanOrEqual(161);
    expect(facts.productSummary!.endsWith("word…")).toBe(true);
  });
  it("keeps only the language of a page that sells nothing", () => {
    expect(pageFacts({ ...page, product: null })).toEqual({ language: "el", productName: null, productPrice: null, productSummary: null });
  });
});
