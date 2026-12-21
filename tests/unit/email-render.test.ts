import { describe, expect, it } from "vitest";
import { applyTestEnv } from "../test-env";

applyTestEnv();

import { contrast, emailBrand, emailPalette, renderConfirmation, renderEmail, type EmailBrand } from "@/lib/email/render";

const base = {
  links: ["https://milianjo.com/product/shampoo/"],
  messageId: "m1",
  ref: "ref123",
  brand: { name: "Milian Jo", accent: "#08d9d6", logoUrl: null, logoSize: null, postalAddress: "" } as EmailBrand,
  unsubscribeUrl: "http://localhost:3000/e/u/tok123",
  imageUrl: (id: string) => (id === "img1" ? "http://localhost:3000/api/widget/image/img1?key=pk" : null),
  language: "en",
};

describe("renderEmail", () => {
  it("escapes HTML in the body", () => {
    const { html, text } = renderEmail({ ...base, body: "<script>alert(1)</script> & <b>bold</b>" });
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;bold&lt;/b&gt;");
    expect(html).not.toContain("<script>");
    expect(text).toContain("<script>alert(1)</script>");
  });

  it("links a stored link straight to the shop, with the ref and the email's id", () => {
    const { html, text } = renderEmail({ ...base, body: "See [Shop](https://milianjo.com/product/shampoo/?a=1) now.", links: ["https://milianjo.com/product/shampoo/?a=1"] });
    expect(html).toMatch(/<a href="https:\/\/milianjo\.com\/product\/shampoo\/\?a=1&amp;cc_ref=ref123&amp;cc_e=m1" style="[^"]+">Shop<\/a>/);
    expect(html).not.toContain("/e/c/");
    expect(text).toContain("Shop (https://milianjo.com/product/shampoo/?a=1&cc_ref=ref123&cc_e=m1)");
  });

  it("drops links that aren't stored, including javascript: ones", () => {
    const { html } = renderEmail({ ...base, body: "[x](https://evil.com) and [y](javascript:alert(1))" });
    expect(html).not.toContain("href=\"https://evil.com");
    expect(html).not.toContain("javascript:");
    expect(html).toMatch(/x and y/);
    expect((html.match(/<a /g) ?? []).length).toBe(1); // only the unsubscribe link
  });

  it("keeps only images the site can serve", () => {
    const { html, text } = renderEmail({ ...base, body: "Look:\n\n[[image:img1]]\n\n[[image:abc]]" });
    expect(html).toContain('<img src="http://localhost:3000/api/widget/image/img1?key=pk" alt=""');
    expect(html).not.toContain("abc");
    expect(text).not.toContain("[[image:");
  });

  it("splits paragraphs on blank lines and keeps single line breaks", () => {
    const { html } = renderEmail({ ...base, body: "Hello Maria,\nthanks!\n\nSecond paragraph." });
    expect(html).toContain(">Hello Maria,<br>thanks!</p>");
    expect(html).toContain(">Second paragraph.</p>");
  });

  it("ends with the unsubscribe footer, in Greek for el", () => {
    const en = renderEmail({ ...base, body: "Hi" });
    expect(en.html).toContain("You&#39;re getting this because you asked Milian Jo for recommendations.");
    expect(en.html).toContain('href="http://localhost:3000/e/u/tok123"');
    expect(en.text).toContain("Unsubscribe: http://localhost:3000/e/u/tok123");
    const el = renderEmail({ ...base, body: "Γεια", language: "el" });
    expect(el.html).toContain("Λαμβάνετε αυτό το email επειδή ζητήσατε προτάσεις από το Milian Jo.");
    expect(el.text).toContain("Διαγραφή: http://localhost:3000/e/u/tok123");
  });

  it("escapes the site name in the footer", () => {
    const { html } = renderEmail({ ...base, brand: { ...base.brand, name: "<Shop>" }, body: "Hi" });
    expect(html).toContain("&lt;Shop&gt;");
    expect(html).not.toContain("<Shop>");
  });
});

describe("the shop's brand", () => {
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  const W: [number, number, number] = [255, 255, 255];

  it("keeps links and the button readable for any accent, even a pale one", () => {
    for (const accent of ["#08d9d6", "#ffd23f", "#ffffff", "#1f2937", "#e91e63", "not-a-colour"]) {
      const p = emailPalette(accent);
      expect(contrast(hex(p.link), W)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(p.button), W)).toBeGreaterThanOrEqual(1.4);
      expect(contrast(hex(p.buttonLabel), hex(p.button))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(p.muted), hex(p.ground))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps the shop's own colour on the button when a label reads on it", () => {
    expect(emailPalette("#ffd23f")).toMatchObject({ button: "#ffd23f", buttonLabel: "#1f2329" });
    expect(emailPalette("#1f2937")).toMatchObject({ button: "#1f2937", buttonLabel: "#ffffff" });
  });

  it("shows the logo when there is one, else the shop's name", () => {
    const withLogo = renderEmail({ ...base, brand: { ...base.brand, logoUrl: "http://localhost:3000/e/logo/s/l.png" }, body: "Hi" });
    expect(withLogo.html).toContain('<img src="http://localhost:3000/e/logo/s/l.png" alt="Milian Jo"');
    const without = renderEmail({ ...base, body: "Hi" });
    expect(without.html).not.toContain("/e/logo/");
    expect(without.html).toContain(">Milian Jo</span>");
  });

  it("writes the name beside a square logo, and leaves a wordmark alone", () => {
    const logoUrl = "http://localhost:3000/e/logo/s/l.png";
    const square = renderEmail({ ...base, brand: { ...base.brand, logoUrl, logoSize: { width: 400, height: 400 } }, body: "Hi" }).html;
    expect(square).toContain('alt="" width="40" height="40"');
    expect(square).toMatch(/<img [^>]+><\/td><td valign="middle"><span [^>]+>Milian Jo<\/span>/);
    const wide = renderEmail({ ...base, brand: { ...base.brand, logoUrl, logoSize: { width: 600, height: 100 } }, body: "Hi" }).html;
    expect(wide).toContain('alt="Milian Jo" width="200" height="33"');
    expect(wide).not.toContain(">Milian Jo</span>");
  });

  it("prints the postal address in the footer of both versions", () => {
    const brand = { ...base.brand, postalAddress: "Ermou 12\n105 63 Athens" };
    const { html, text } = renderEmail({ ...base, brand, body: "Hi" });
    expect(html).toContain("Ermou 12<br>105 63 Athens");
    expect(text).toContain("Milian Jo\nErmou 12\n105 63 Athens");
  });

  it("builds the brand from a site", () => {
    const site = { id: "s1", name: "Milian Jo", accentColor: "#123456", emailLogoKey: "sites/s1/email-logo/abc.png", emailLogoWidth: 400, emailLogoHeight: 400, postalAddress: "" };
    expect(emailBrand(site)).toEqual({
      name: "Milian Jo",
      accent: "#123456",
      logoUrl: "http://localhost:3000/e/logo/s1/abc.png",
      logoSize: { width: 400, height: 400 },
      postalAddress: "",
    });
  });

  it("puts the feedback link in a button", () => {
    const { html, text } = renderEmail({ ...base, kind: "buyer", feedbackUrl: "http://localhost:3000/e/f/fb", body: "Hi" });
    expect(html).toMatch(/<td bgcolor="#[0-9a-f]{6}"[^>]*><a href="http:\/\/localhost:3000\/e\/f\/fb"/);
    expect(text).toContain("Tell us what you think of your purchase: http://localhost:3000/e/f/fb");
  });
});

describe("renderConfirmation", () => {
  it("asks once, with a button, the plain link and what happens if they didn't ask", () => {
    const link = "http://localhost:3000/e/confirm/tok";
    const { subject, html, text } = renderConfirmation({ brand: base.brand, language: "en", link });
    expect(subject).toBe("Please confirm your email for Milian Jo");
    expect(html).toContain(">Confirm my email</a>");
    expect((html.match(new RegExp(`href="${link}"`, "g")) ?? []).length).toBe(2);
    expect(html).toContain("The link works for 7 days.");
    expect(html).not.toContain("Unsubscribe");
    expect(text).toContain(`Confirm my email: ${link}`);
  });

  it("is in Greek for el", () => {
    const { subject, html } = renderConfirmation({ brand: base.brand, language: "el", link: "http://x/e/confirm/t" });
    expect(subject).toBe("Επιβεβαιώστε το email σας για το Milian Jo");
    expect(html).toContain('lang="el"');
    expect(html).toContain("Επιβεβαίωση του email μου");
  });
});
