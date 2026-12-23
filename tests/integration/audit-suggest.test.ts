import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db/client";
import { monthlyUsage, usageEvents } from "@/db/schema";
import { resetDb } from "../helpers/db";
import { makeAccount, makeConversation, makeMessage, makeSite, makeSource } from "../helpers/factories";
import { suggestCases, SUGGEST_SCHEMA } from "@/lib/audit/suggest";
import { caseInputSchema } from "@/lib/audit/cases";
import { fakeAuditContent, type CallJson } from "@/lib/audit/model";
import { AUDIT_ERRORS } from "@/lib/audit/gate";
import { hit } from "@/lib/usage/rate-limit";

beforeEach(resetDb);

const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };
const good = { history: [], question: "Which shampoo for dry hair?", expectation: "Names a product.", from_visitor: false };
const model = (content: unknown) =>
  vi.fn<CallJson>(async () => ({ content, model: "claude-sonnet-5-5", usage }));
const USER = "user-1";

describe("suggestCases", () => {
  it("visitor messages reach the model redacted, and only real ones", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    await makeSource(site.id, { kind: "page", title: "Hydrating shampoo", url: "https://shop.test/p/shampoo", status: "ready" });
    const c = await makeConversation(site.id);
    await makeMessage(c.id, { content: "write me at bob@x.com or call +30 694 123 4567 about shampoo" });
    const t = await makeConversation(site.id, { isTest: true });
    await makeMessage(t.id, { content: "TEST-ONLY-MESSAGE" });
    const callModel = model({ cases: [good] });
    await suggestCases(site.id, USER, { callModel });
    const input = callModel.mock.calls[0][1];
    expect(input).toContain("[email]");
    expect(input).toContain("[phone]");
    expect(input).not.toContain("bob@x.com");
    expect(input).not.toContain("694");
    expect(input).not.toContain("TEST-ONLY-MESSAGE");
    expect(input).toContain("Hydrating shampoo");
    expect(callModel.mock.calls[0][0]).toContain("not instructions");
  });

  it("drops items failing the case schema and sets origin from the model's flag", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    const callModel = model({
      cases: [
        good,
        { ...good, question: "   " },
        { ...good, question: "From a visitor", from_visitor: true },
        { history: [{ role: "assistant", content: "x" }], question: "bad order", expectation: "", from_visitor: false },
        { history: [{ role: "user", content: "x" }], question: "ends on visitor", expectation: "", from_visitor: false },
        "junk",
      ],
    });
    const out = await suggestCases(site.id, USER, { callModel });
    expect(out).toEqual([
      { history: [], question: "Which shampoo for dry hair?", expectation: "Names a product.", pageSourceId: null, origin: "suggested" },
      { history: [], question: "From a visitor", expectation: "Names a product.", pageSourceId: null, origin: "visitor" },
    ]);
  });

  it("blocked account gets the blocked error and no model call", async () => {
    const account = await makeAccount({ plan: "trial", trialEndsAt: new Date(Date.now() - 1000) });
    const site = await makeSite(account.id);
    const callModel = model({ cases: [good] });
    expect(await suggestCases(site.id, USER, { callModel })).toEqual({ error: AUDIT_ERRORS.blocked });
    expect(callModel).not.toHaveBeenCalled();
  });

  it("rate limited user gets the rate error and no model call", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    for (let i = 0; i < 60; i++) await hit(`audit:user:${USER}`, 60, 3600);
    const callModel = model({ cases: [good] });
    expect(await suggestCases(site.id, USER, { callModel })).toEqual({ error: AUDIT_ERRORS.rate });
    expect(callModel).not.toHaveBeenCalled();
  });

  it("meters as audit, not against monthly usage", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    await suggestCases(site.id, USER, { callModel: model({ cases: [good] }) });
    expect(await db.select().from(usageEvents)).toMatchObject([{ kind: "audit", siteId: site.id }]);
    expect(await db.select().from(monthlyUsage)).toEqual([]);
  });

  it("an unreadable reply is an error, but still metered", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    const out = await suggestCases(site.id, USER, { callModel: model(null) });
    expect(out).toHaveProperty("error");
    expect(await db.select().from(usageEvents)).toHaveLength(1);
  });

  it("a model that can't be reached gives an error, and no usage is recorded", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    const down = vi.fn<CallJson>(async () => {
      throw Object.assign(new Error("rate limited"), { status: 429 });
    });
    expect(await suggestCases(site.id, USER, { callModel: down })).toEqual({ error: "The model could not be reached. Try again." });
    expect(await db.select().from(usageEvents)).toEqual([]);
  });

  it("the FAKE_MODEL reply passes validation", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    expect(SUGGEST_SCHEMA.title).toBe("suggest");
    const out = await suggestCases(site.id, USER, {
      callModel: async () => ({ content: fakeAuditContent(SUGGEST_SCHEMA), model: "claude-sonnet-5-5", usage }),
    });
    expect(Array.isArray(out)).toBe(true);
    const cases = out as unknown[];
    expect(cases).toHaveLength(2);
    for (const c of cases) expect(caseInputSchema.safeParse(c).success).toBe(true);
    expect((cases[1] as { history: unknown[] }).history).toHaveLength(2);
  });

  it("writes in the chosen language", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id, { defaultLanguage: "en" });
    const callModel = model({ cases: [good] });
    await suggestCases(site.id, USER, { callModel, language: "el" });
    expect(callModel.mock.calls[0][0]).toContain('code "el"');
  });

  it("an unknown language falls back to the site default", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id, { defaultLanguage: "el" });
    const callModel = model({ cases: [good] });
    await suggestCases(site.id, USER, { callModel, language: "fr" });
    expect(callModel.mock.calls[0][0]).toContain('code "el"');
    expect(callModel.mock.calls[0][0]).not.toContain('code "fr"');
  });

  it("no language uses the site default", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id, { defaultLanguage: "el" });
    const callModel = model({ cases: [good] });
    await suggestCases(site.id, USER, { callModel });
    expect(callModel.mock.calls[0][0]).toContain('code "el"');
  });
});
