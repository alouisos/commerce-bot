import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { monthlyUsage, sites } from "@/db/schema";
import { ValidationError } from "@/lib/errors";
import { addSendingDomain, canOfferEmail, canSendEmail, refreshSendingDomain, removeSendingDomain } from "@/lib/email/domain";
import { DomainExistsError, EmailNotConfiguredError, setProviderForTests, type DnsRecord } from "@/lib/email/provider";
import { monthKey } from "@/lib/usage/meter";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";

const current = vi.hoisted(() => ({ user: { id: "", email: "" } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { addSendingDomainAction } from "@/app/app/sites/[siteId]/settings/actions";

const RECORDS: DnsRecord[] = [
  { type: "TXT", name: "resend._domainkey", value: "p=MIGf", status: "not_started" },
  { type: "MX", name: "send", value: "feedback-smtp.eu-west-1.amazonses.com", priority: 10, status: "not_started" },
];

let remote = "not_started";
const calls: string[] = [];
function fakeDomains() {
  setProviderForTests({
    createDomain: async (name) => {
      calls.push(`create:${name}`);
      return { id: "dom_1", status: "not_started", records: RECORDS };
    },
    getDomain: async (id) => {
      calls.push(`get:${id}`);
      return { id, status: remote, records: RECORDS };
    },
    verifyDomain: async (id) => {
      calls.push(`verify:${id}`);
    },
    findDomain: async (name) => {
      calls.push(`find:${name}`);
      return null;
    },
    deleteDomain: async (id) => {
      calls.push(`delete:${id}`);
    },
  });
}

beforeEach(async () => {
  await resetDb();
  remote = "not_started";
  calls.length = 0;
  fakeDomains();
});
afterEach(() => setProviderForTests(null));

const reload = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0];
const now = new Date("2026-11-10T10:00:00Z");

async function shop() {
  const account = await makeAccount({ plan: "starter" });
  const site = await makeSite(account.id, { baseUrl: "https://www.milianjo.com" });
  return { account, site };
}

describe("sending domain", () => {
  it("adds the shop's own registrable domain as pending", async () => {
    const { site } = await shop();
    expect(await addSendingDomain(site.id, "  MilianJo.com ")).toEqual(RECORDS);
    expect(calls).toEqual(["create:milianjo.com"]);
    expect(await reload(site.id)).toMatchObject({
      sendingDomain: "milianjo.com",
      sendingDomainId: "dom_1",
      sendingDomainStatus: "pending",
    });
  });

  it.each(["evil.com", "com", "notmilianjo.com", "https://milianjo.com", "milianjo.com/path", "a b.com"])(
    "refuses %s",
    async (domain) => {
      const { site } = await shop();
      await expect(addSendingDomain(site.id, domain)).rejects.toThrow(ValidationError);
      expect(calls).toEqual([]);
      expect((await reload(site.id)).sendingDomainStatus).toBe("none");
    },
  );

  it("names the reason for another brand's domain", async () => {
    const { site } = await shop();
    await expect(addSendingDomain(site.id, "evil.com")).rejects.toThrow(
      new ValidationError("Use your website's own domain"),
    );
  });

  it("refresh maps verified, then canSendEmail turns true", async () => {
    const { account, site } = await shop();
    await addSendingDomain(site.id, "milianjo.com");
    expect(await canSendEmail(await reload(site.id), account, now)).toBe(false);

    expect((await refreshSendingDomain(site.id)).status).toBe("pending");
    remote = "verified";
    const res = await refreshSendingDomain(site.id);
    expect(res).toEqual({ status: "verified", records: RECORDS });
    expect(calls).toContain("verify:dom_1");
    expect(await canSendEmail(await reload(site.id), account, now)).toBe(true);

    remote = "failed";
    expect((await refreshSendingDomain(site.id)).status).toBe("failed");
  });

  it("the monthly email cap stops sending", async () => {
    const { account, site } = await shop();
    await db.update(sites).set({ sendingDomain: "milianjo.com", sendingDomainStatus: "verified" }).where(eq(sites.id, site.id));
    await db.insert(monthlyUsage).values({ accountId: account.id, month: monthKey(now), emails: 999 });
    expect(await canSendEmail(await reload(site.id), account, now)).toBe(true);
    await db.update(monthlyUsage).set({ emails: 1000 }).where(eq(monthlyUsage.accountId, account.id));
    expect(await canSendEmail(await reload(site.id), account, now)).toBe(false);
  });

  it("an expired trial can't send", async () => {
    const account = await makeAccount({ plan: "trial", trialEndsAt: new Date("2026-11-01T00:00:00Z") });
    const site = await makeSite(account.id, { sendingDomain: "example.com", sendingDomainStatus: "verified" });
    expect(await canSendEmail(site, account, now)).toBe(false);
  });

  it("remove clears the domain and deletes it at the provider", async () => {
    const { site } = await shop();
    await addSendingDomain(site.id, "milianjo.com");
    await removeSendingDomain(site.id);
    expect(await reload(site.id)).toMatchObject({ sendingDomain: null, sendingDomainId: null, sendingDomainStatus: "none" });
    expect(calls).toEqual(["create:milianjo.com", "delete:dom_1"]);
  });

  it("without a provider key: EmailNotConfiguredError, and the action says so", async () => {
    setProviderForTests(null);
    const { account, site } = await shop();
    await expect(addSendingDomain(site.id, "milianjo.com")).rejects.toBeInstanceOf(EmailNotConfiguredError);

    const u = await makeUser();
    await makeMembership(account.id, u.id);
    current.user = { id: u.id, email: u.email };
    const fd = new FormData();
    fd.set("domain", "milianjo.com");
    expect(await addSendingDomainAction(site.id, {}, fd)).toEqual({ error: "Email isn't set up on this server yet." });
  });
});

describe("a domain the provider already has", () => {
  // Our provider account (name -> domain), and names registered in some other provider account.
  let ours: Map<string, { id: string; status: string }>;
  let elsewhere: Set<string>;
  let plainErrors: boolean;
  let failDelete: boolean;
  let n: number;
  const log: string[] = [];

  beforeEach(() => {
    ours = new Map();
    elsewhere = new Set();
    plainErrors = false;
    failDelete = false;
    n = 0;
    log.length = 0;
    setProviderForTests({
      createDomain: async (name) => {
        log.push(`create:${name}`);
        if (ours.has(name) || elsewhere.has(name)) {
          const msg = `The ${name} domain has been registered already.`;
          throw plainErrors ? new Error(msg) : new DomainExistsError(msg);
        }
        const d = { id: `dom_${++n}`, status: "not_started" };
        ours.set(name, d);
        return { ...d, records: RECORDS };
      },
      getDomain: async (id) => ({ id, status: [...ours.values()].find((d) => d.id === id)?.status ?? "not_started", records: RECORDS }),
      findDomain: async (name) => {
        log.push(`find:${name}`);
        const d = ours.get(name);
        return d ? { ...d, records: RECORDS } : null;
      },
      deleteDomain: async (id) => {
        log.push(`delete:${id}`);
        if (failDelete) throw new Error("provider down");
        for (const [name, d] of ours) if (d.id === id) ours.delete(name);
      },
    });
  });

  /** milianjo.com as our provider already has it, verified, linked to `linkedTo` (or to no site). */
  async function existing(linkedTo: string | null) {
    ours.set("milianjo.com", { id: "dom_old", status: "verified" });
    if (linkedTo) {
      return makeSite(linkedTo, {
        baseUrl: "https://www.milianjo.com",
        sendingDomain: "milianjo.com",
        sendingDomainId: "dom_old",
        sendingDomainStatus: "verified",
      });
    }
    return null;
  }

  it("one no site uses is deleted and added again, so the new claimant proves DNS control", async () => {
    const { site } = await shop();
    await existing(null);
    expect(await addSendingDomain(site.id, "milianjo.com")).toEqual(RECORDS);
    expect(log).toEqual(["create:milianjo.com", "find:milianjo.com", "delete:dom_old", "create:milianjo.com"]);
    expect(await reload(site.id)).toMatchObject({
      sendingDomain: "milianjo.com",
      sendingDomainId: "dom_1",
      sendingDomainStatus: "pending",
    });
  });

  it("one a site in the same account uses is shared, with its status", async () => {
    const { account, site } = await shop();
    const other = (await existing(account.id))!;
    expect(await addSendingDomain(site.id, "milianjo.com")).toEqual(RECORDS);
    expect(log).toEqual(["create:milianjo.com", "find:milianjo.com"]);
    expect(await reload(site.id)).toMatchObject({
      sendingDomain: "milianjo.com",
      sendingDomainId: "dom_old",
      sendingDomainStatus: "verified",
    });
    expect(await reload(other.id)).toMatchObject({ sendingDomainId: "dom_old", sendingDomainStatus: "verified" });
  });

  it("adding the site's own domain again keeps it", async () => {
    const { account } = await shop();
    const site = (await existing(account.id))!;
    await addSendingDomain(site.id, "milianjo.com");
    expect(await reload(site.id)).toMatchObject({ sendingDomainId: "dom_old", sendingDomainStatus: "verified" });
    expect(log).not.toContain("delete:dom_old");
  });

  it("one another Concierge account uses is refused, and nothing changes", async () => {
    const { site } = await shop();
    const victim = await makeAccount({ plan: "starter" });
    const theirs = (await existing(victim.id))!;
    await expect(addSendingDomain(site.id, "milianjo.com")).rejects.toThrow(
      new ValidationError("milianjo.com is already used by another Concierge account."),
    );
    expect(log).toEqual(["create:milianjo.com", "find:milianjo.com"]);
    expect(await reload(site.id)).toMatchObject({ sendingDomain: null, sendingDomainId: null, sendingDomainStatus: "none" });
    expect(await reload(theirs.id)).toMatchObject({ sendingDomainId: "dom_old", sendingDomainStatus: "verified" });
    expect(ours.get("milianjo.com")?.id).toBe("dom_old");
  });

  it("one registered in another provider account is refused with what to do", async () => {
    const { site } = await shop();
    elsewhere.add("milianjo.com");
    await expect(addSendingDomain(site.id, "milianjo.com")).rejects.toThrow(
      new ValidationError(
        "milianjo.com is registered with another email provider account. Remove it there first, or contact support.",
      ),
    );
    expect(log).toEqual(["create:milianjo.com", "find:milianjo.com"]);
    expect((await reload(site.id)).sendingDomainStatus).toBe("none");
  });

  it("recognises the provider's plain 'registered already' error too", async () => {
    plainErrors = true;
    const { site } = await shop();
    await existing(null);
    await addSendingDomain(site.id, "milianjo.com");
    expect(log).toContain("delete:dom_old");
    expect((await reload(site.id)).sendingDomainId).toBe("dom_1");
  });

  it("other provider errors still say the provider couldn't add it", async () => {
    const { site } = await shop();
    setProviderForTests({
      createDomain: async () => {
        throw new Error("rate limited");
      },
    });
    await expect(addSendingDomain(site.id, "milianjo.com")).rejects.toThrow(
      new ValidationError("The email provider couldn't add milianjo.com: rate limited"),
    );
  });

  it("remove keeps the provider domain while another site uses it", async () => {
    const { account, site } = await shop();
    await existing(account.id);
    await addSendingDomain(site.id, "milianjo.com");
    await removeSendingDomain(site.id);
    expect(await reload(site.id)).toMatchObject({ sendingDomain: null, sendingDomainId: null, sendingDomainStatus: "none" });
    expect(log).not.toContain("delete:dom_old");
    expect(ours.get("milianjo.com")?.id).toBe("dom_old");
  });

  it("remove clears the site even when the provider can't delete; the next add cleans up", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { site } = await shop();
    await addSendingDomain(site.id, "milianjo.com");
    failDelete = true;
    await removeSendingDomain(site.id);
    expect(await reload(site.id)).toMatchObject({ sendingDomain: null, sendingDomainId: null, sendingDomainStatus: "none" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("dom_1"));
    warn.mockRestore();

    failDelete = false;
    log.length = 0;
    await addSendingDomain(site.id, "milianjo.com");
    expect(log).toEqual(["create:milianjo.com", "find:milianjo.com", "delete:dom_1", "create:milianjo.com"]);
    expect((await reload(site.id)).sendingDomainId).toBe("dom_2");
  });

  it("switching to another domain deletes the one left behind", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id, { baseUrl: "https://shop.milianjo.com" });
    await addSendingDomain(site.id, "shop.milianjo.com");
    await addSendingDomain(site.id, "milianjo.com");
    expect(log).toEqual(["create:shop.milianjo.com", "create:milianjo.com", "delete:dom_1"]);
    expect((await reload(site.id)).sendingDomainId).toBe("dom_2");
  });
});

describe("sending domain settings UI", () => {
  it("suggests the registrable host, then lists the records while pending", async () => {
    const { default: SettingsPage } = await import("@/app/app/sites/[siteId]/settings/page");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { account, site } = await shop();
    const u = await makeUser();
    await makeMembership(account.id, u.id);
    current.user = { id: u.id, email: u.email };
    const render = async () =>
      renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ siteId: site.id }) } as never));

    expect(await render()).toMatch(/name="domain"[^>]*value="milianjo.com"|value="milianjo.com"[^>]*name="domain"/);
    await addSendingDomain(site.id, "milianjo.com");
    const pending = await render();
    expect(pending).toContain("resend._domainkey");
    expect(pending).toContain("Add these records at your domain provider, then check.");
    expect(pending).toContain("Check now");
    expect(pending).toContain("Waiting for DNS");
    expect(pending).toContain('aria-label="Copy TXT record value"');
    remote = "verified";
    await refreshSendingDomain(site.id);
    const verified = await render();
    expect(verified).toContain("Emails are sent from hello@milianjo.com.");
    expect(verified).toMatch(/class="badge badge-ok">Verified</);
  });

  it("says so when a pending domain's records can't be loaded", async () => {
    const { default: SettingsPage } = await import("@/app/app/sites/[siteId]/settings/page");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { account, site } = await shop();
    const u = await makeUser();
    await makeMembership(account.id, u.id);
    current.user = { id: u.id, email: u.email };
    await addSendingDomain(site.id, "milianjo.com");
    setProviderForTests({
      getDomain: async () => {
        throw new Error("provider down");
      },
    });
    const html = renderToStaticMarkup(await SettingsPage({ params: Promise.resolve({ siteId: site.id }) } as never));
    expect(html).toContain("The DNS records for this domain couldn&#x27;t be loaded right now.");
    expect(html).not.toContain("Add these records at your domain provider");
    expect(html).toContain("Check now");
  });
});

describe("canOfferEmail", () => {
  it("needs a verified domain on top of emailAsk, a live plan and emails left", async () => {
    const account = await makeAccount({ plan: "starter" });
    const unverified = await makeSite(account.id, { sendingDomain: "milianjo.com", sendingDomainStatus: "pending" });
    const verified = await makeSite(account.id, { sendingDomain: "milianjo.com", sendingDomainStatus: "verified" });
    expect(await canOfferEmail(unverified, account)).toBe(false);
    expect(await canOfferEmail({ ...unverified, sendingDomain: null, sendingDomainStatus: "none" }, account)).toBe(false);
    expect(await canOfferEmail(verified, account)).toBe(true);
    expect(await canOfferEmail({ ...verified, emailAsk: false }, account)).toBe(false);
  });
});
