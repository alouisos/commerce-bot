// Turns a stored email body (plain text with [text](url) links and [[image:ID]] markers) into the shop's
// branded HTML and a plain-text twin. Everything is escaped; only stored links become links.
//
// Email clients are the constraint: one 600px column of nested tables, inline styles only, system fonts,
// a bulletproof button (a link inside a coloured cell), and no CSS a client might drop that the email needs.
import { emailCopyFor, fillSite } from "@/lib/copy/defaults";
import type { Site } from "@/db/schema";
import { appBaseUrl } from "@/lib/widget/config";

const TOKEN = /\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)|\[\[image:([A-Za-z0-9-]{1,64})\]\]/g;

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export const unsubscribePageUrl = (token: string) => `${appBaseUrl()}/e/u/${token}`;
/** The List-Unsubscribe target: a POST here unsubscribes at once (RFC 8058). */
export const oneClickUrl = (token: string) => `${appBaseUrl()}/e/u/${token}/one-click`;

/** A buyer's unsubscribe page and its List-Unsubscribe target (buyer emails only; chat follow-ups are separate). */
export const buyerUnsubscribePageUrl = (token: string) => `${appBaseUrl()}/e/b/${token}`;
export const buyerOneClickUrl = (token: string) => `${appBaseUrl()}/e/b/${token}/one-click`;
/** The page where a buyer rates what they bought, one per buyer email. */
export const feedbackUrl = (token: string) => `${appBaseUrl()}/e/f/${token}`;

/** The redirect links of emails sent before links went straight to the shop; still served for those. */
export const trackedUrl = (messageId: string, index: number) => `${appBaseUrl()}/e/c/${messageId}/${index}`;

/**
 * A link straight to the shop's own page, so the email's links match its sender's domain (spam filters
 * notice when they don't). cc_ref attributes the visit; cc_e names the email, and the shop's widget reports
 * the click. Our own redirect domain no longer appears in the body.
 */
export function directUrl(target: string, ref: string, messageId: string): string {
  const url = new URL(target);
  url.searchParams.set("cc_ref", ref);
  url.searchParams.set("cc_e", messageId);
  return url.toString();
}

// --- the shop's brand ---------------------------------------------------------------------------------

export type EmailBrand = {
  /** The shop's name, as the header (when there's no logo) and the footer show it. */
  name: string;
  /** The shop's accent colour (#rrggbb), the same one its chat widget uses. */
  accent: string;
  logoUrl: string | null;
  /** The logo's pixel size, when known: it sets the drawn width, and whether the name goes beside it. */
  logoSize: { width: number; height: number } | null;
  /** The shop's postal address, one line per line; empty when the owner hasn't given one. */
  postalAddress: string;
};

/** The public URL of a site's email logo: the storage key's random file name makes it unguessable and cache-safe. */
export const emailLogoUrl = (siteId: string, key: string) => `${appBaseUrl()}/e/logo/${siteId}/${key.split("/").pop()}`;

export type BrandSite = Pick<
  Site,
  "id" | "name" | "accentColor" | "emailLogoKey" | "emailLogoWidth" | "emailLogoHeight" | "postalAddress"
>;

export function emailBrand(site: BrandSite): EmailBrand {
  const known = site.emailLogoKey && site.emailLogoWidth && site.emailLogoHeight;
  return {
    name: site.name,
    accent: site.accentColor,
    logoUrl: site.emailLogoKey ? emailLogoUrl(site.id, site.emailLogoKey) : null,
    logoSize: known ? { width: site.emailLogoWidth!, height: site.emailLogoHeight! } : null,
    postalAddress: site.postalAddress,
  };
}

type Rgb = [number, number, number];

function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

function luminance([r, g, b]: Rgb): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [31, 35, 41];
const FALLBACK: Rgb = [31, 41, 55];

/** The accent darkened (keeping its hue) until it reaches `min` contrast on white. */
function darkenTo(c: Rgb, min: number): Rgb {
  let out = c;
  for (let i = 0; i < 40 && contrast(out, WHITE) < min; i++) out = out.map((v) => v * 0.92) as Rgb;
  return out;
}

const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => v + (b[i] - v) * t) as Rgb;

/** The colours one email uses, all derived from the shop's accent and all readable. */
export function emailPalette(accentHex: string) {
  const accent = parseHex(accentHex) ?? FALLBACK;
  // Links are body-size text: 4.5:1 on white.
  const link = darkenTo(accent, 4.5);
  // The button keeps the shop's own colour whenever a label reads on it (dark text on a light accent, white on
  // a deep one), and stays distinct from the white card. Only a colour neither label reads on is darkened.
  let button = contrast(accent, WHITE) < 1.4 ? darkenTo(accent, 1.4) : accent;
  let label = contrast(WHITE, button) >= contrast(INK, button) ? WHITE : INK;
  if (contrast(label, button) < 4.5) {
    button = darkenTo(button, 4.5);
    label = WHITE;
  }
  return {
    ink: toHex(INK),
    link: toHex(link),
    button: toHex(button),
    buttonLabel: toHex(label),
    // The page around the card: a whisper of the shop's colour, so the email reads as theirs.
    ground: toHex(mix(WHITE, accent, 0.07)),
    // Footer text sits on the ground: tinted from the accent, and still 4.5:1 there.
    muted: toHex(darkenTo(mix([92, 98, 106], accent, 0.25), 4.8)),
    rule: toHex(mix(WHITE, accent, 0.16)),
  };
}

// --- the frame --------------------------------------------------------------------------------------

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;

type Palette = ReturnType<typeof emailPalette>;

const LOGO_HEIGHT = 40;
const LOGO_MAX_WIDTH = 200;
/** Narrower than this (width over height), a logo is a mark, not a wordmark: the shop's name goes beside it. */
const WORDMARK_RATIO = 2;

function header(brand: EmailBrand, p: Palette): string {
  const name = escapeHtml(brand.name);
  const nameText = (size: number) =>
    `<span style="font-family:${FONT};font-size:${size}px;line-height:28px;font-weight:700;color:${p.ink};letter-spacing:-0.01em">${name}</span>`;
  if (!brand.logoUrl) return `<tr><td style="padding:28px 32px 20px;border-bottom:1px solid ${p.rule}">${nameText(20)}</td></tr>`;

  // Width and height in attributes too: Outlook ignores CSS sizes on images.
  const ratio = brand.logoSize ? brand.logoSize.width / brand.logoSize.height : null;
  const width = ratio ? Math.min(LOGO_MAX_WIDTH, Math.round(LOGO_HEIGHT * ratio)) : null;
  const height = ratio && width ? Math.round(width / ratio) : LOGO_HEIGHT;
  const size = width
    ? `width="${width}" height="${height}" style="display:block;width:${width}px;height:${height}px;`
    : `height="${LOGO_HEIGHT}" style="display:block;height:${LOGO_HEIGHT}px;width:auto;max-width:${LOGO_MAX_WIDTH}px;`;
  const besideName = ratio !== null && ratio < WORDMARK_RATIO;
  // With the name written beside it, the image is decoration to a screen reader; alone, it carries the name.
  const img = `<img src="${escapeHtml(brand.logoUrl)}" alt="${besideName ? "" : name}" ${size}border:0;outline:none;text-decoration:none">`;
  const mark = besideName
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td valign="middle" style="padding:0 12px 0 0">${img}</td><td valign="middle">${nameText(19)}</td></tr></table>`
    : img;
  return `<tr><td style="padding:28px 32px 20px;border-bottom:1px solid ${p.rule}">${mark}</td></tr>`;
}

/** A link inside a coloured cell: the one shape of button every client draws. */
function button(label: string, href: string, p: Palette): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 20px"><tr><td bgcolor="${p.button}" style="border-radius:4px;background:${p.button}"><a href="${escapeHtml(href)}" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:600;color:${p.buttonLabel};text-decoration:none;border-radius:4px">${escapeHtml(label)}</a></td></tr></table>`;
}

function footer(brand: EmailBrand, p: Palette, why: string | null, unsubscribe: { label: string; url: string } | null): string {
  const lines: string[] = [`<strong style="color:${p.ink};font-weight:600">${escapeHtml(brand.name)}</strong>`];
  const address = brand.postalAddress
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (address.length) lines.push(address.map(escapeHtml).join("<br>"));
  const reason = [
    why ? escapeHtml(why) : "",
    unsubscribe
      ? `<a href="${escapeHtml(unsubscribe.url)}" style="color:${p.muted};text-decoration:underline">${escapeHtml(unsubscribe.label)}</a>`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  if (reason) lines.push(reason);
  return `<tr><td style="padding:20px 32px 8px;font-family:${FONT};font-size:13px;line-height:20px;color:${p.muted}">${lines
    .map((l, i) => `<p style="margin:0 0 ${i === lines.length - 1 ? 0 : 10}px">${l}</p>`)
    .join("")}</td></tr>`;
}

function frame(input: { brand: EmailBrand; language: string; title: string; content: string; footer: string; palette: Palette }): string {
  const { palette: p } = input;
  return `<!doctype html><html lang="${escapeHtml(input.language)}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(input.title)}</title></head><body style="margin:0;padding:0;background:${p.ground};-webkit-text-size-adjust:100%"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${p.ground}" style="background:${p.ground}"><tr><td align="center" style="padding:24px 12px 32px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border-radius:6px;border:1px solid ${p.rule}">${header(input.brand, p)}<tr><td style="padding:24px 32px 12px;font-family:${FONT};font-size:16px;line-height:26px;color:${p.ink}">${input.content}</td></tr></table><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px">${input.footer}</table></td></tr></table></body></html>`;
}

const para = (html: string) => `<p style="margin:0 0 16px">${html}</p>`;

// --- the emails -------------------------------------------------------------------------------------

export function renderEmail(input: {
  body: string;
  links: string[];
  messageId: string;
  /** The recipient's attribution ref (cc_ref), added to every link. */
  ref: string;
  brand: EmailBrand;
  /** The email's subject, as the HTML document's title. */
  subject?: string;
  unsubscribeUrl: string;
  imageUrl: (id: string) => string | null;
  language: string;
  /** Why they get this email; the follow-up wording by default. */
  kind?: "follow-up" | "buyer";
  /** A "leave feedback" button after the text. */
  feedbackUrl?: string;
}): { html: string; text: string } {
  const p = emailPalette(input.brand.accent);
  const htmlParts: string[] = [];
  const textParts: string[] = [];
  const paragraphs = input.body
    .replace(/\r\n?/g, "\n")
    .split(/\n[ \t]*\n/)
    .map((x) => x.trim())
    .filter(Boolean);

  for (const block of paragraphs) {
    let html = "";
    let text = "";
    let last = 0;
    const images: string[] = [];
    for (const m of block.matchAll(TOKEN)) {
      const before = block.slice(last, m.index);
      html += escapeHtml(before);
      text += before;
      last = m.index + m[0].length;
      if (m[3] !== undefined) {
        const src = input.imageUrl(m[3]);
        if (src) {
          images.push(
            `<img src="${escapeHtml(src)}" alt="" width="536" style="display:block;width:100%;max-width:536px;height:auto;border:0;border-radius:4px;margin:4px 0 20px">`,
          );
        }
        continue;
      }
      const [, label, url] = m;
      if (input.links.includes(url)) {
        const href = directUrl(url, input.ref, input.messageId);
        html += `<a href="${escapeHtml(href)}" style="color:${p.link};text-decoration:underline;font-weight:600">${escapeHtml(label)}</a>`;
        text += `${label} (${href})`;
      } else {
        html += escapeHtml(label);
        text += label;
      }
    }
    html += escapeHtml(block.slice(last));
    text += block.slice(last);
    const lines = html.split("\n").map((l) => l.trim());
    const content = lines.filter((l, i) => l || i === 0).join("<br>");
    if (content.trim()) htmlParts.push(para(content));
    // An image stands on its own, never inside a paragraph.
    htmlParts.push(...images);
    const plain = text
      .split("\n")
      .map((l) => l.trim())
      .join("\n")
      .trim();
    if (plain) textParts.push(plain);
  }

  const { copy } = emailCopyFor(input.language);
  if (input.feedbackUrl) {
    htmlParts.push(button(copy.buyerFeedback, input.feedbackUrl, p));
    textParts.push(`${copy.buyerFeedback}: ${input.feedbackUrl}`);
  }
  const why = fillSite(input.kind === "buyer" ? copy.buyerFooter : copy.footer, input.brand.name);
  const html = frame({
    brand: input.brand,
    language: input.language,
    title: input.subject ?? input.brand.name,
    content: htmlParts.join(""),
    footer: footer(input.brand, p, why, { label: copy.unsubscribeButton, url: input.unsubscribeUrl }),
    palette: p,
  });
  textParts.push(["--", input.brand.name, ...plainAddress(input.brand), why, `${copy.unsubscribeButton}: ${input.unsubscribeUrl}`].join("\n"));
  return { html, text: textParts.join("\n\n") };
}

const plainAddress = (brand: EmailBrand) =>
  brand.postalAddress
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** The double opt-in email: what they asked for, one button, and what happens if they didn't ask. */
export function renderConfirmation(input: { brand: EmailBrand; language: string; link: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const p = emailPalette(input.brand.accent);
  const { copy } = emailCopyFor(input.language);
  const subject = fillSite(copy.confirmSubject, input.brand.name);
  const ask = fillSite(copy.confirmPrompt, input.brand.name);
  const content = [
    `<h1 style="margin:0 0 12px;font-family:${FONT};font-size:22px;line-height:30px;font-weight:700;color:${p.ink};letter-spacing:-0.01em">${escapeHtml(copy.confirmTitle)}</h1>`,
    para(escapeHtml(ask)),
    button(copy.confirmButton, input.link, p),
    `<p style="margin:0 0 8px;font-size:14px;line-height:22px;color:${p.ink}">${escapeHtml(copy.confirmFine)}</p>`,
    `<p style="margin:0 0 16px;font-size:13px;line-height:20px;color:${p.muted};word-break:break-all">${escapeHtml(copy.confirmLinkLabel)} <a href="${escapeHtml(input.link)}" style="color:${p.link}">${escapeHtml(input.link)}</a></p>`,
  ].join("");
  const html = frame({
    brand: input.brand,
    language: input.language,
    title: subject,
    content,
    footer: footer(input.brand, p, null, null),
    palette: p,
  });
  const text = [
    copy.confirmTitle,
    ask,
    `${copy.confirmButton}: ${input.link}`,
    copy.confirmFine,
    ["--", input.brand.name, ...plainAddress(input.brand)].join("\n"),
  ].join("\n\n");
  return { subject, html, text };
}
