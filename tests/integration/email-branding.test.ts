import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { sites } from "@/db/schema";
import { GET as logoGET } from "@/app/e/logo/[siteId]/[file]/route";
import { ValidationError } from "@/lib/errors";
import { emailPreviewHtml } from "@/lib/email/preview";
import { removeEmailLogo, setEmailLogo, setPostalAddress } from "@/lib/site-settings";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite } from "../helpers/factories";

/** A PNG's signature and IHDR header, enough for the type and size checks. */
const pngBytes = (width: number, height: number) => {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, width);
  new DataView(b.buffer).setUint32(20, height);
  return b;
};
const png = (extra = 0, width = 400, height = 400) =>
  new File([new Uint8Array([...pngBytes(width, height), ...new Array(extra).fill(1)])], "logo.png", { type: "image/png" });
const reload = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0];
const fetchLogo = (siteId: string, file: string) =>
  logoGET(new Request(`http://localhost:3000/e/logo/${siteId}/${file}`), { params: Promise.resolve({ siteId, file }) });

beforeEach(resetDb);

describe("email logo", () => {
  it("takes PNG or JPEG, never WEBP (Outlook can't show it)", async () => {
    const site = await makeSite((await makeAccount()).id);
    const webp = new File([new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")], "a.webp", { type: "image/webp" });
    await expect(setEmailLogo(site.id, webp)).rejects.toBeInstanceOf(ValidationError);
    await setEmailLogo(site.id, png(0, 640, 160));
    const after = await reload(site.id);
    expect(after.emailLogoKey).toMatch(new RegExp(`^sites/${site.id}/email-logo/[0-9a-f-]{36}\\.png$`));
    expect([after.emailLogoWidth, after.emailLogoHeight]).toEqual([640, 160]);
    const broken = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "b.png", { type: "image/png" });
    await expect(setEmailLogo(site.id, broken)).rejects.toBeInstanceOf(ValidationError);
  });

  it("serves every logo the site uploaded, so delivered emails keep theirs; removing only stops later use", async () => {
    const site = await makeSite((await makeAccount()).id);
    await setEmailLogo(site.id, png());
    const first = (await reload(site.id)).emailLogoKey!.split("/").pop()!;
    await setEmailLogo(site.id, png(4));
    const second = (await reload(site.id)).emailLogoKey!.split("/").pop()!;
    expect(second).not.toBe(first);
    for (const file of [first, second]) {
      const res = await fetchLogo(site.id, file);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("image/png");
    }
    await removeEmailLogo(site.id);
    expect((await reload(site.id)).emailLogoKey).toBeNull();
    expect((await reload(site.id)).emailLogoWidth).toBeNull();
    expect((await fetchLogo(site.id, second)).status).toBe(200);
  });

  it("refuses names outside the logo folder", async () => {
    const site = await makeSite((await makeAccount()).id);
    expect((await fetchLogo(site.id, "../greeting/x.png")).status).toBe(404);
    expect((await fetchLogo("nope", "0b3c1a52-6f0e-4c3a-9d43-2f1e5b6a7c8d.png")).status).toBe(404);
    expect((await fetchLogo(site.id, "0b3c1a52-6f0e-4c3a-9d43-2f1e5b6a7c8d.png")).status).toBe(404);
  });
});

describe("postal address", () => {
  it("keeps up to 6 trimmed lines and refuses more", async () => {
    const site = await makeSite((await makeAccount()).id);
    await setPostalAddress(site.id, "  Ermou   12 \r\n\r\n105 63 Athens\nGreece ");
    expect((await reload(site.id)).postalAddress).toBe("Ermou 12\n105 63 Athens\nGreece");
    await expect(setPostalAddress(site.id, "a\nb\nc\nd\ne\nf\ng")).rejects.toBeInstanceOf(ValidationError);
    await setPostalAddress(site.id, "");
    expect((await reload(site.id)).postalAddress).toBe("");
  });

  it("appears in the settings preview with the shop's logo", async () => {
    const site = await makeSite((await makeAccount()).id, { name: "Milian Jo", defaultLanguage: "el" });
    await setPostalAddress(site.id, "Ermou 12\nAthens");
    await setEmailLogo(site.id, png());
    const html = emailPreviewHtml(await reload(site.id));
    expect(html).toContain("Ermou 12<br>Athens");
    expect(html).toContain(`/e/logo/${site.id}/`);
    expect(html).toContain('lang="el"');
  });
});
