import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";

// The fake chat model, with every request kept so the prompt and context can be checked.
const requests = vi.hoisted(() => [] as { system: string; context: string; message: string }[]);
vi.mock("@/lib/chat/model", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/chat/model")>();
  return {
    ...mod,
    streamModelReply: (req: Parameters<typeof mod.streamModelReply>[0]) => {
      requests.push(req);
      return mod.streamModelReply(req);
    },
  };
});

// A hook run when a job is queued (addText queues the fact's ingestion), to change the DB in between.
const queueHook = vi.hoisted(() => ({ run: null as null | (() => Promise<void>) }));
vi.mock("@/lib/jobs", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/jobs")>();
  return {
    ...mod,
    enqueue: async (...args: Parameters<typeof mod.enqueue>) => {
      const hook = queueHook.run;
      queueHook.run = null;
      if (hook) await hook();
      return mod.enqueue(...args);
    },
  };
});

const current = vi.hoisted(() => ({ user: { id: "", email: "" } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/db/client";
import { accounts, auditCases, auditChanges, auditResults, kbSources, sites, usageEvents } from "@/db/schema";
import { createCases, listCases, MAX_ACTIVE_CASES, type CaseInput } from "@/lib/audit/cases";
import { applyFix, FIX_ERRORS, listChanges, previewFix, rerunCase, saveLevers, suggestFix, undoChange, type ProposedFix } from "@/lib/audit/fix";
import { AUDIT_ERRORS } from "@/lib/audit/gate";
import type { CallJson } from "@/lib/audit/model";
import { runAudit, startAudit } from "@/lib/audit/run";
import { ValidationError } from "@/lib/errors";
import { updateLevers } from "@/lib/site-settings";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeSource, makeUser } from "../helpers/factories";
import { addFactAction, applyFixAction, saveLeversAction, suggestFixAction, undoChangeAction } from "@/app/app/sites/[siteId]/audit/fix-actions";

beforeEach(async () => {
  await resetDb();
  requests.length = 0;
  queueHook.run = null;
});

const usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };
const problem: CallJson = async () => ({
  content: {
    verdict: "problem",
    findings: [{ kind: "talks_out_of_products", explanation: "It pushes the colour line on someone who never coloured her hair." }],
    likely_cause: "shop_rules",
  },
  model: "claude-sonnet-5-5",
  usage,
});

const history = [
  { role: "user" as const, content: "Do I need the whole range?" },
  { role: "assistant" as const, content: "Have you coloured your hair?" },
];

const caseInput = (over: Partial<CaseInput> = {}): CaseInput => ({
  history,
  question: "No, never.",
  pageSourceId: null,
  expectation: "",
  origin: "owner",
  ...over,
});

/** A site with one finished run whose single result is a problem. */
async function setup() {
  const account = await makeAccount({ plan: "starter" });
  const site = await makeSite(account.id, { guardrails: "Never mention discounts." });
  const owner = await makeUser();
  await makeMembership(account.id, owner.id);
  current.user = { id: owner.id, email: owner.email };
  const [saved] = await createCases(site.id, [caseInput()]);
  const started = await startAudit(site.id, owner.id);
  if ("error" in started) throw new Error(started.error);
  await runAudit(started.runId, { callModel: problem });
  const [result] = await db.select().from(auditResults);
  requests.length = 0;
  return { account, site, owner, caseId: saved.id, result };
}

const guardrailsFix = (after: string): ProposedFix => ({
  lever: "guardrails",
  after,
  explanation: "The bot needs a rule about uncoloured hair.",
  expectation: "Does not push the colour line on uncoloured hair.",
});

const siteRow = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0];

describe("previewing a fix", () => {
  it("preview applies overrides without touching the site row or knowledge", async () => {
    const { site, owner, result } = await setup();
    const before = await siteRow(site.id);
    const usageBefore = (await db.select().from(usageEvents)).length;

    const rule = "Never mention discounts.\nDo not recommend colour products for uncoloured hair.";
    const out = await previewFix(site.id, owner.id, result.id, guardrailsFix(rule), { callModel: problem });
    if ("error" in out) throw new Error(out.error);
    expect(out.reply.answer).toContain("Test reply about");
    expect(out.review?.verdict).toBe("problem");
    expect(requests[0].system).toContain("Do not recommend colour products for uncoloured hair.");
    expect(requests[0].message).toBe("No, never.");

    const fact: ProposedFix = {
      lever: "knowledge",
      title: "Colour care",
      text: "The colour-care line is only for coloured hair.",
      explanation: "The bot did not know who the colour line is for.",
      expectation: "",
    };
    const out2 = await previewFix(site.id, owner.id, result.id, fact, { callModel: problem });
    if ("error" in out2) throw new Error(out2.error);
    expect(requests[1].context).toContain("The colour-care line is only for coloured hair.");
    // The second preview runs with the site's current guardrails, not the first preview's.
    expect(requests[1].system).not.toContain("uncoloured hair");

    expect(await siteRow(site.id)).toEqual(before);
    expect(await db.select().from(kbSources)).toEqual([]);
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect((await db.select().from(usageEvents)).length).toBeGreaterThan(usageBefore);
    expect((await db.select().from(usageEvents)).every((e) => e.kind === "audit")).toBe(true);
  });

  it("rerunCase answers with the current levers, not the run's snapshot", async () => {
    const { site, owner, result } = await setup();
    await updateLevers(site.id, { guardrails: "Always be brief." });
    const out = await rerunCase(site.id, owner.id, result.id, { callModel: problem });
    if ("error" in out) throw new Error(out.error);
    expect(requests[0].system).toContain("Always be brief.");
    expect(requests[0].system).not.toContain("Never mention discounts.");
    expect(out.review?.verdict).toBe("problem");
  });
});

describe("suggesting a fix", () => {
  it("returns the fake fix, with the owner's words as the expectation", async () => {
    const { site, owner, result } = await setup();
    const out = await suggestFix(site.id, owner.id, result.id, "She never coloured it, so no colour line.");
    if ("error" in out) throw new Error(out.error);
    expect(out.lever).toBe("guardrails");
    expect(out.explanation.length).toBeGreaterThan(0);
    expect(out.expectation).toBe("She never coloured it, so no colour line.");
    const noWords = await suggestFix(site.id, owner.id, result.id, "");
    if ("error" in noWords) throw new Error(noWords.error);
    expect(noWords.expectation.length).toBeGreaterThan(0);
    const events = await db.select().from(usageEvents);
    expect(events.every((e) => e.kind === "audit")).toBe(true);
  });

  it("model calls are refused once the trial has ended", async () => {
    const { account, site, owner, result } = await setup();
    await db.update(accounts).set({ plan: "trial", trialEndsAt: new Date(Date.now() - 1000) }).where(eq(accounts.id, account.id));
    expect(await suggestFix(site.id, owner.id, result.id, "")).toEqual({ error: AUDIT_ERRORS.blocked });
    expect(await previewFix(site.id, owner.id, result.id, guardrailsFix("Be kind."))).toEqual({ error: AUDIT_ERRORS.blocked });
    expect(await rerunCase(site.id, owner.id, result.id)).toEqual({ error: AUDIT_ERRORS.blocked });
    expect(requests).toEqual([]);
  });

  it("a model fix with an empty answer style gives a clear error", async () => {
    const { site, owner, result } = await setup();
    const fake: CallJson = async () => ({
      content: { lever: "answerStyle", after: "", title: null, text: null, explanation: "Be factual.", expectation: "" },
      model: "claude-sonnet-5-5",
      usage,
    });
    expect(await suggestFix(site.id, owner.id, result.id, "", { callModel: fake })).toEqual({ error: FIX_ERRORS.unreadable });
  });

  it("a model fix with guardrails past the limit gets the Settings message", async () => {
    const { site, owner, result } = await setup();
    const fake: CallJson = async () => ({
      content: { lever: "guardrails", after: "x".repeat(2001), title: null, text: null, explanation: "", expectation: "" },
      model: "claude-sonnet-5-5",
      usage,
    });
    expect(await suggestFix(site.id, owner.id, result.id, "", { callModel: fake })).toEqual({
      error: "Guardrails are at most 2,000 characters",
    });
  });

  it("a model that can't be reached gives an error, and no usage is recorded", async () => {
    const { site, owner, result } = await setup();
    const before = (await db.select().from(usageEvents)).length;
    const down: CallJson = async () => {
      throw Object.assign(new Error("overloaded"), { status: 529 });
    };
    expect(await suggestFix(site.id, owner.id, result.id, "", { callModel: down })).toEqual({ error: FIX_ERRORS.unreachable });
    expect(await db.select().from(usageEvents)).toHaveLength(before);
  });

  it("reads a lever named with capitals", async () => {
    const { site, owner, result } = await setup();
    const fake: CallJson = async () => ({
      content: { lever: "AnswerStyle", after: "factual", title: null, text: null, explanation: "Be careful.", expectation: "" },
      model: "claude-sonnet-5-5",
      usage,
    });
    expect(await suggestFix(site.id, owner.id, result.id, "", { callModel: fake })).toMatchObject({ lever: "answerStyle", after: "factual" });
    const fact: CallJson = async () => ({
      content: { lever: "KNOWLEDGE", after: null, title: "Colour", text: "Only for coloured hair.", explanation: "", expectation: "" },
      model: "claude-sonnet-5-5",
      usage,
    });
    expect(await suggestFix(site.id, owner.id, result.id, "", { callModel: fact })).toMatchObject({
      lever: "knowledge",
      title: "Colour",
      text: "Only for coloured hair.",
    });
  });

  it("the action refuses a result of another site", async () => {
    const { owner } = await setup();
    const other = await makeAccount();
    const otherSite = await makeSite(other.id);
    await makeMembership(other.id, owner.id);
    const [result] = await db.select().from(auditResults);
    expect(await suggestFixAction(otherSite.id, result.id, "")).toEqual({ error: "Result not found" });
  });
});

describe("applying a fix", () => {
  it("apply writes the guardrails, logs before/after, and saves the case with origin fix", async () => {
    const { site, owner, result, caseId } = await setup();
    const rule = "Never mention discounts.\nDo not recommend colour products for uncoloured hair.";

    // The result's case still exists: its expectation is updated.
    const out = await applyFix(site.id, owner.id, result.id, guardrailsFix(rule), "No colour line for uncoloured hair.");
    if ("error" in out) throw new Error(out.error);
    expect((await siteRow(site.id)).guardrails).toBe(rule);
    const [change] = await db.select().from(auditChanges);
    expect(change).toMatchObject({
      id: out.changeId,
      lever: "guardrails",
      before: "Never mention discounts.",
      after: rule,
      resultId: result.id,
      userId: owner.id,
      undoneAt: null,
    });
    const cases = await listCases(site.id);
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ id: caseId, expectation: "No colour line for uncoloured hair." });

    // Once the case is gone, applying saves the result's conversation as a new case.
    await db.delete(auditCases).where(eq(auditCases.id, caseId));
    const again = await applyFix(site.id, owner.id, result.id, { lever: "personality", after: "expert", explanation: "", expectation: "" }, "Explains why.");
    if ("error" in again) throw new Error(again.error);
    const [created] = await listCases(site.id);
    expect(created).toMatchObject({ origin: "fix", history, question: "No, never.", expectation: "Explains why." });
    expect((await siteRow(site.id)).personality).toBe("expert");
  });

  it("apply of a knowledge fix creates a text source and undo deletes it", async () => {
    const { site, owner, result } = await setup();
    const fix: ProposedFix = {
      lever: "knowledge",
      title: "Colour care",
      text: "The colour-care line is only for coloured hair.",
      explanation: "",
      expectation: "",
    };
    const out = await applyFix(site.id, owner.id, result.id, fix, "");
    if ("error" in out) throw new Error(out.error);
    const [source] = await db.select().from(kbSources);
    expect(source).toMatchObject({ kind: "text", title: "Colour care" });
    const [change] = await db.select().from(auditChanges);
    expect(change).toMatchObject({ lever: "knowledge", before: null, after: { sourceId: source.id } });

    expect(await undoChange(site.id, owner.id, out.changeId)).toBeUndefined();
    expect(await db.select().from(kbSources)).toEqual([]);
    const [undone] = await db.select().from(auditChanges);
    expect(undone.undoneAt).toBeInstanceOf(Date);
  });

  it("rejects a guardrails fix that exceeds the limit and writes nothing", async () => {
    const { site, owner, result, caseId } = await setup();
    await db.delete(auditCases).where(eq(auditCases.id, caseId));
    const out = await applyFix(site.id, owner.id, result.id, guardrailsFix("x".repeat(2001)), "Something");
    expect(out).toEqual({ error: "Guardrails are at most 2,000 characters" });
    expect((await siteRow(site.id)).guardrails).toBe("Never mention discounts.");
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect(await db.select().from(auditCases)).toEqual([]);
  });

  it("rejects a fix that would go past the case cap and writes nothing", async () => {
    const { site, owner, result, caseId } = await setup();
    await db.delete(auditCases).where(eq(auditCases.id, caseId));
    await createCases(site.id, Array.from({ length: MAX_ACTIVE_CASES }, (_, i) => caseInput({ question: `Q${i}` })));
    const out = await applyFix(site.id, owner.id, result.id, { lever: "knowledge", title: "T", text: "Fact.", explanation: "", expectation: "" }, "");
    expect(out).toEqual({ error: "A test set holds at most 50 questions. Archive some first." });
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect(await db.select().from(kbSources)).toEqual([]);
  });

  it("rejects an answer-style fix with no value and writes nothing", async () => {
    const { site, owner, result } = await setup();
    const fix = { lever: "answerStyle", after: "", explanation: "", expectation: "" } as unknown as ProposedFix;
    expect(await applyFix(site.id, owner.id, result.id, fix, "Something")).toEqual({ error: "Choose an answer style" });
    expect(await previewFix(site.id, owner.id, result.id, fix)).toEqual({ error: "Choose an answer style" });
    expect((await siteRow(site.id)).answerStyle).toBe("sales");
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect((await listCases(site.id))[0].expectation).toBe("");
  });

  it("rejects a fix that sets the value the setting already has, and writes nothing", async () => {
    const { site, owner, result } = await setup();
    const out = await applyFix(site.id, owner.id, result.id, guardrailsFix("Never mention discounts."), "Something");
    expect(out).toEqual({ error: "That setting already has this value." });
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect((await listCases(site.id))[0].expectation).toBe("");
  });

  it("removes the fact again when the transaction fails after it was stored", async () => {
    const { site, owner, result, caseId } = await setup();
    await db.delete(auditCases).where(eq(auditCases.id, caseId));
    // The cap is free at the check before the fact is stored, and full by the time the transaction runs.
    queueHook.run = async () => {
      await createCases(site.id, Array.from({ length: MAX_ACTIVE_CASES }, (_, i) => caseInput({ question: `Q${i}` })));
    };
    const fact: ProposedFix = { lever: "knowledge", title: "T", text: "Fact.", explanation: "", expectation: "" };
    expect(await applyFix(site.id, owner.id, result.id, fact, "")).toEqual({
      error: "A test set holds at most 50 questions. Archive some first.",
    });
    expect(await db.select().from(kbSources)).toEqual([]);
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect(await listCases(site.id)).toHaveLength(MAX_ACTIVE_CASES);
  });

  it("asks a result whose case is gone on the page it was answered on", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    const owner = await makeUser();
    const page = await makeSource(site.id, { kind: "page", url: "https://example.com/colour", title: "Colour care" });
    const [saved] = await createCases(site.id, [caseInput({ pageSourceId: page.id })]);
    const started = await startAudit(site.id, owner.id);
    if ("error" in started) throw new Error(started.error);
    await runAudit(started.runId, { callModel: problem });
    const [result] = await db.select().from(auditResults);
    expect(result.page?.url).toBe("https://example.com/colour");
    await db.delete(auditCases).where(eq(auditCases.id, saved.id));

    const preview = await previewFix(site.id, owner.id, result.id, guardrailsFix("Be kind."), { callModel: problem });
    if ("error" in preview) throw new Error(preview.error);
    expect(preview.reply.page.url).toBe("https://example.com/colour");
    const rerun = await rerunCase(site.id, owner.id, result.id, { callModel: problem });
    if ("error" in rerun) throw new Error(rerun.error);
    expect(rerun.reply.page.url).toBe("https://example.com/colour");
    const applied = await applyFix(site.id, owner.id, result.id, guardrailsFix("Be kind."), "");
    if ("error" in applied) throw new Error(applied.error);
    expect((await listCases(site.id))[0]).toMatchObject({ origin: "fix", pageSourceId: page.id });

    // No matching page left: the new case goes on the home page.
    await db.update(kbSources).set({ excluded: true }).where(eq(kbSources.id, page.id));
    await db.delete(auditCases);
    const again = await applyFix(site.id, owner.id, result.id, guardrailsFix("Be very kind."), "");
    if ("error" in again) throw new Error(again.error);
    expect((await listCases(site.id))[0].pageSourceId).toBeNull();
  });

  it("a knowledge fix past the plan's storage limit is an error, not a crash, and writes nothing", async () => {
    const { site, owner, result } = await setup();
    await makeSource(site.id, { bytes: Math.round(99.99 * 1024 * 1024) });
    const fact: ProposedFix = { lever: "knowledge", title: "T", text: "F".repeat(20_000), explanation: "", expectation: "" };
    expect(await applyFixAction(site.id, result.id, fact, "")).toEqual({ error: "Storage limit reached for your plan" });
    expect(await addFactAction(site.id, { title: "T", text: "F".repeat(20_000) })).toEqual({
      error: "Storage limit reached for your plan",
    });
    expect(await db.select().from(auditChanges)).toEqual([]);
    expect(await db.select().from(kbSources)).toHaveLength(1);
  });

  it("the action applies a fix for the signed-in user", async () => {
    const { site, result } = await setup();
    const out = await applyFixAction(site.id, result.id, guardrailsFix("Be kind."), "Kind.");
    expect(out).toMatchObject({ changeId: expect.any(String) });
    expect((await siteRow(site.id)).guardrails).toBe("Be kind.");
  });
});

describe("undoing a change", () => {
  it("restores the value before the change", async () => {
    const { site, owner, result } = await setup();
    const out = await applyFix(site.id, owner.id, result.id, guardrailsFix("Be kind."), "");
    if ("error" in out) throw new Error(out.error);
    expect(await undoChangeAction(site.id, out.changeId)).toEqual({ saved: true });
    expect((await siteRow(site.id)).guardrails).toBe("Never mention discounts.");
    expect(await undoChange(site.id, owner.id, out.changeId)).toEqual({ error: "This change was already undone." });
  });

  it("undo refuses when the lever changed since", async () => {
    const { site, owner, result } = await setup();
    const out = await applyFix(site.id, owner.id, result.id, guardrailsFix("Be kind."), "");
    if ("error" in out) throw new Error(out.error);
    await updateLevers(site.id, { guardrails: "Be very kind." });
    expect(await undoChange(site.id, owner.id, out.changeId)).toEqual({
      error: "This setting has changed since. Edit it directly instead.",
    });
    expect((await siteRow(site.id)).guardrails).toBe("Be very kind.");
    const [change] = await db.select().from(auditChanges);
    expect(change.undoneAt).toBeNull();
  });

  it("undoes a model change back to the server default", async () => {
    const { site, owner } = await setup();
    expect((await siteRow(site.id)).chatModel).toBeNull();
    await saveLevers(site.id, owner.id, { chatModel: "claude-haiku-5-5" });
    const [change] = await db.select().from(auditChanges);
    expect(change).toMatchObject({ lever: "chatModel", before: null, after: "claude-haiku-5-5" });
    expect(await undoChange(site.id, owner.id, change.id)).toBeUndefined();
    expect((await siteRow(site.id)).chatModel).toBeNull();
  });
});

describe("editing levers directly", () => {
  it("saveLevers logs only levers that changed", async () => {
    const { site, owner } = await setup();
    await saveLevers(site.id, owner.id, {
      guardrails: "Never mention discounts.",
      personality: "expert",
      personalityNotes: "",
      answerStyle: "factual",
    });
    const row = await siteRow(site.id);
    expect(row).toMatchObject({ personality: "expert", answerStyle: "factual", guardrails: "Never mention discounts." });
    const changes = await db.select().from(auditChanges);
    expect(changes.map((c) => [c.lever, c.before, c.after, c.resultId]).sort()).toEqual([
      ["answerStyle", "sales", "factual", null],
      ["personality", "friendly", "expert", null],
    ]);
  });

  it("the action returns the Settings message for a bad value", async () => {
    const { site } = await setup();
    expect(await saveLeversAction(site.id, { guardrails: "x".repeat(2001) })).toEqual({
      error: "Guardrails are at most 2,000 characters",
    });
    expect(await saveLeversAction(site.id, { personalityNotes: "Warm." })).toEqual({ saved: true });
  });

  it("updateLevers rejects an unknown personality with the Settings message", async () => {
    const { site } = await setup();
    await expect(updateLevers(site.id, { personality: "grumpy" as never })).rejects.toThrow(
      new ValidationError("Choose a personality for the bot"),
    );
    expect((await siteRow(site.id)).personality).toBe("friendly");
  });

  it("adding a fact logs a knowledge change that can be undone", async () => {
    const { site, owner } = await setup();
    const out = await addFactAction(site.id, { title: "Shipping", text: "We ship within 2 days." });
    expect(out).toMatchObject({ saved: true });
    const [source] = await db.select().from(kbSources);
    const [change] = await db.select().from(auditChanges);
    expect(change).toMatchObject({ lever: "knowledge", after: { sourceId: source.id }, resultId: null, userId: owner.id });
    await undoChange(site.id, owner.id, change.id);
    expect(await db.select().from(kbSources)).toEqual([]);
  });
});

describe("recent changes", () => {
  it("listChanges returns the site's changes newest first, with undoneAt, up to the limit", async () => {
    const { site, owner } = await setup();
    const other = await makeSite((await makeAccount()).id);
    const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 10, min));
    await db.insert(auditChanges).values([
      { siteId: site.id, userId: owner.id, lever: "personality", before: "friendly", after: "expert", createdAt: at(1) },
      { siteId: site.id, userId: owner.id, lever: "answerStyle", before: "sales", after: "factual", createdAt: at(3), undoneAt: at(4) },
      { siteId: site.id, userId: owner.id, lever: "guardrails", before: "", after: "Be kind.", createdAt: at(2) },
      { siteId: other.id, userId: owner.id, lever: "guardrails", before: "", after: "Elsewhere.", createdAt: at(5) },
    ]);
    const all = await listChanges(site.id);
    expect(all.map((c) => c.lever)).toEqual(["answerStyle", "guardrails", "personality"]);
    expect(all[0].undoneAt).toEqual(at(4));
    expect(all[1].undoneAt).toBeNull();
    expect((await listChanges(site.id, 2)).map((c) => c.lever)).toEqual(["answerStyle", "guardrails"]);
  });
});
