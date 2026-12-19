import { describe, expect, it } from "vitest";
import { lookupDmarc } from "@/lib/email/dmarc";

const err = (code: string) => Object.assign(new Error(code), { code });
const dns = (zone: Record<string, string[][] | string>) => async (name: string) => {
  const v = zone[name];
  if (v === undefined) throw err("ENOTFOUND");
  if (typeof v === "string") throw err(v);
  return v;
};

describe("lookupDmarc", () => {
  it("finds the domain's own record, also split in chunks", async () => {
    expect(await lookupDmarc("milianjo.com", dns({ "_dmarc.milianjo.com": [["v=DMARC1; ", "p=none;"]] }))).toBe("present");
  });
  it("falls back to the parent domain", async () => {
    expect(await lookupDmarc("mail.milianjo.com", dns({ "_dmarc.milianjo.com": [["v=DMARC1; p=reject"]] }))).toBe("present");
  });
  it("is missing when no TXT record starts with v=DMARC1", async () => {
    expect(await lookupDmarc("milianjo.com", dns({ "_dmarc.milianjo.com": [["google-site-verification=x"]] }))).toBe("missing");
    expect(await lookupDmarc("milianjo.com", dns({ "_dmarc.milianjo.com": "ENODATA" }))).toBe("missing");
    expect(await lookupDmarc("milianjo.com", dns({}))).toBe("missing");
  });
  it("is unknown when DNS fails, so an outage never shows a warning", async () => {
    expect(await lookupDmarc("milianjo.com", dns({ "_dmarc.milianjo.com": "ETIMEOUT" }))).toBe("unknown");
  });
});
