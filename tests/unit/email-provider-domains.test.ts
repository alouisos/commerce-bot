import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyTestEnv } from "../test-env";

applyTestEnv();
process.env.RESEND_API_KEY = "re_test";

// The Resend SDK's domain calls, as the provider sees them.
const domains = vi.hoisted(() => ({
  create: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  remove: vi.fn(),
  verify: vi.fn(),
}));
vi.mock("resend", () => ({
  Resend: class {
    domains = domains;
  },
}));

import { DomainExistsError, createDomain, deleteDomain, findDomain, isDomainExistsMessage } from "@/lib/email/provider";

const ok = <T>(data: T) => ({ data, error: null, headers: null });
const fail = (message: string) => ({ data: null, error: { message, statusCode: 403, name: "validation_error" }, headers: null });
const listed = (name: string, id: string) => ({ id, name, status: "verified", created_at: "", region: "eu-west-1", capabilities: {} });

beforeEach(() => vi.clearAllMocks());

describe("Resend domains", () => {
  it("names 'registered already' as DomainExistsError, other failures as plain errors", async () => {
    domains.create.mockResolvedValueOnce(fail("The milianjo.com domain has been registered already."));
    await expect(createDomain("milianjo.com")).rejects.toBeInstanceOf(DomainExistsError);
    domains.create.mockResolvedValueOnce(fail("Invalid domain"));
    const err = await createDomain("milianjo.com").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(DomainExistsError);
  });

  it("finds a domain by name across pages, with its records", async () => {
    domains.list
      .mockResolvedValueOnce(ok({ object: "list", has_more: true, data: [listed("a.com", "d1"), listed("b.com", "d2")] }))
      .mockResolvedValueOnce(ok({ object: "list", has_more: false, data: [listed("milianjo.com", "d3")] }));
    domains.get.mockResolvedValueOnce(
      ok({ id: "d3", status: "verified", records: [{ type: "TXT", name: "resend._domainkey", value: "p=x", status: "verified" }] }),
    );
    expect(await findDomain("MilianJo.com")).toEqual({
      id: "d3",
      status: "verified",
      records: [{ type: "TXT", name: "resend._domainkey", value: "p=x", status: "verified" }],
    });
    expect(domains.list).toHaveBeenNthCalledWith(1, { limit: 100 });
    expect(domains.list).toHaveBeenNthCalledWith(2, { limit: 100, after: "d2" });
    expect(domains.get).toHaveBeenCalledWith("d3");
  });

  it("null when our account doesn't have it", async () => {
    domains.list.mockResolvedValueOnce(ok({ object: "list", has_more: false, data: [listed("a.com", "d1")] }));
    expect(await findDomain("milianjo.com")).toBeNull();
    expect(domains.get).not.toHaveBeenCalled();
  });

  it("deletes by id, and throws the provider's error", async () => {
    domains.remove.mockResolvedValueOnce(ok({ id: "d1", object: "domain", deleted: true }));
    await deleteDomain("d1");
    expect(domains.remove).toHaveBeenCalledWith("d1");
    domains.remove.mockResolvedValueOnce(fail("Domain not found"));
    await expect(deleteDomain("d1")).rejects.toThrow("Domain not found");
  });

  it("recognises the 'already registered' wordings", () => {
    expect(isDomainExistsMessage("The milianjo.com domain has been registered already.")).toBe(true);
    expect(isDomainExistsMessage("Domain already exists")).toBe(true);
    expect(isDomainExistsMessage("Invalid domain")).toBe(false);
  });
});
