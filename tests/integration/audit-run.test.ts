import { beforeEach, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";

// The fake chat model, with every request kept so the prompt and history can be checked.
const requests = vi.hoisted(() => [] as { system: string; history: { role: string; content: string }[]; message: string }[]);
vi.mock("@/lib/chat/model", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/chat/model")>();
  return {
    ...mod,
    streamModelReply: (req: Parameters<typeof mod.streamModelReply>[0]) => {
      requests.push(req);
      // A reply that ran out of output tokens before any text: billed all the same.
      if (req.message === "Empty") {
        const usage = { inputTokens: 500, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 };
        const done = Promise.reject(new mod.ModelEmptyReplyError("claude-sonnet-5-5", usage));
        done.catch(() => {});
        return { textStream: (async function* () {})(), done };
      }
      return mod.streamModelReply(req);
    },
  };
});

// enqueue can be made to fail, to check the run it was for is not left queued.
const queue = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/jobs", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@/lib/jobs")>();
  return {
    ...mod,
    enqueue: (...args: Parameters<typeof mod.enqueue>) => (queue.fail ? Promise.reject(new Error("queue down")) : mod.enqueue(...args)),
  };
});

const current = vi.hoisted(() => ({ user: { id: "", email: "" } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { db } from "@/db/client";
import { accounts, auditResults, auditRuns, monthlyUsage, usageEvents } from "@/db/schema";
import { createCases, type CaseInput } from "@/lib/audit/cases";
import { AUDIT_ERRORS } from "@/lib/audit/gate";
import type { CallJson } from "@/lib/audit/model";
import { compareRuns, latestRuns, liveBotBlocked, RUN_ERRORS, RUN_STALE_SECONDS, runAudit, startAudit, type AuditRunView } from "@/lib/audit/run";
import { clearEnqueuedJobs, enqueuedJobs, JOBS } from "@/lib/jobs";
import { updateSiteSettings } from "@/lib/site-settings";
import { monthKey } from "@/lib/usage/meter";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";
import { setOwnerVerdictAction, startAuditAction } from "@/app/app/sites/[siteId]/audit/run-actions";

beforeEach(async () => {
  await resetDb();
  clearEnqueuedJobs();
  queue.fail = false;
  requests.length = 0;
});

const usage = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 };
const good = { verdict: "good", findings: [], likely_cause: null };
const problem = {
  verdict: "problem",
  findings: [{ kind: "talks_out_of_products", explanation: "It pushes the colour line on someone who never coloured her hair." }],
  likely_cause: "shop_rules",
};

/** A reviewer that calls an answer a problem when its question mentions "line", and good otherwise. */
const reviewer: CallJson = async (_system, input) => ({
  content: /QUESTION">\nVisitor: [^\n]*line/.test(input) ? problem : good,
  model: "claude-sonnet-5-5",
  usage,
});

const input = (over: Partial<CaseInput> = {}): CaseInput => ({
  history: [],
  question: "Which shampoo?",
  pageSourceId: null,
  expectation: "",
  origin: "owner",
  ...over,
});

async function setup(accountOpts: Parameters<typeof makeAccount>[0] = { plan: "starter" }) {
  const account = await makeAccount(accountOpts);
  const site = await makeSite(account.id, { guardrails: "Never mention discounts." });
  const owner = await makeUser();
  return { account, site, owner };
}

async function started(siteId: string, userId: string, now?: Date): Promise<string> {
  const out = await startAudit(siteId, userId, now ? { now } : {});
  if ("error" in out) throw new Error(out.error);
  return out.runId;
}

describe("running an audit", () => {
  it("runs every active case and saves verdicts and costs", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input({ question: "Do I need the whole line?" }), input({ question: "Which shampoo?" })]);
    const runId = await started(site.id, owner.id);
    expect(enqueuedJobs()).toEqual([{ name: JOBS.auditRun, data: { runId }, options: {} }]);
    const [queued] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(queued).toMatchObject({ status: "queued", total: 2, startedBy: owner.id });

    await runAudit(runId, { callModel: reviewer });

    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run).toMatchObject({ status: "done", total: 2, good: 1, problems: 1, errors: 0 });
    expect(run.finishedAt).toBeInstanceOf(Date);
    const results = await db.select().from(auditResults).where(eq(auditResults.runId, runId)).orderBy(asc(auditResults.question));
    expect(results.map((r) => [r.question, r.verdict])).toEqual([
      ["Do I need the whole line?", "problem"],
      ["Which shampoo?", "good"],
    ]);
    expect(results[0]).toMatchObject({ findings: problem.findings, likelyCause: "shop_rules" });
    expect(results[0].answer).toContain("Test reply about");
    expect(results[0].followUps.length).toBeGreaterThan(0);
    expect(results[0].page?.url).toBe("https://example.com");
    expect(results[1].likelyCause).toBeNull();
    for (const r of results) expect(r.costMicros).toBeGreaterThan(0);
    expect(run.costMicros).toBe(results[0].costMicros + results[1].costMicros);
    const events = await db.select().from(usageEvents);
    expect(events.every((e) => e.kind === "audit")).toBe(true);
    expect(events.reduce((n, e) => n + e.costMicros, 0)).toBe(run.costMicros);
    expect(await db.select().from(monthlyUsage)).toEqual([]);
  });

  it("passes the case history to the answer", async () => {
    const { site, owner } = await setup();
    const history = [
      { role: "user" as const, content: "Which shampoo for my hair?" },
      { role: "assistant" as const, content: "Have you coloured your hair?" },
    ];
    await createCases(site.id, [input({ history, question: "Never." })]);
    const runId = await started(site.id, owner.id);
    await runAudit(runId, { callModel: reviewer });
    expect(requests).toHaveLength(1);
    expect(requests[0].history).toEqual(history);
    expect(requests[0].message).toBe("Never.");
    const [result] = await db.select().from(auditResults);
    expect(result.history).toEqual(history);
  });

  it("uses the settings snapshot even if settings change mid-run", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const runId = await started(site.id, owner.id);
    await updateSiteSettings(site.id, {
      botName: site.botName,
      accentColor: site.accentColor,
      corner: site.corner,
      defaultLanguage: site.defaultLanguage,
      guardrails: "Always offer a discount.",
      personality: site.personality,
      personalityNotes: site.personalityNotes,
      greetings: [],
      allowedOrigins: site.allowedOrigins,
      proactivity: site.proactivity,
    });
    await runAudit(runId, { callModel: reviewer });
    expect(requests[0].system).toContain("Never mention discounts.");
    expect(requests[0].system).not.toContain("Always offer a discount.");
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run.settings.guardrails).toBe("Never mention discounts.");
  });

  it("a reviewer failure saves an error result and the run finishes", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input({ question: "Throws" }), input({ question: "Refused" }), input({ question: "Bad shape" })]);
    const runId = await started(site.id, owner.id);
    const flaky: CallJson = async (_s, text) => {
      if (text.includes("Visitor: Throws")) throw new Error("overloaded");
      if (text.includes("Visitor: Refused")) return { content: null, model: "claude-sonnet-5-5", usage };
      return { content: { verdict: "maybe" }, model: "claude-sonnet-5-5", usage };
    };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await runAudit(runId, { callModel: flaky });
    spy.mockRestore();
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run).toMatchObject({ status: "done", total: 3, good: 0, problems: 0, errors: 3 });
    const results = await db.select().from(auditResults);
    expect(results).toHaveLength(3);
    for (const r of results) {
      expect(r.verdict).toBe("error");
      expect(r.answer).toContain("Test reply about");
    }
    // The refused and malformed reviews still cost their tokens.
    expect(results.filter((r) => r.costMicros > 0)).toHaveLength(2);
  });

  it("an answer that fails saves an error result with no answer, and its tokens are still metered", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input({ question: "Empty" }), input({ question: "Which shampoo?" })]);
    const runId = await started(site.id, owner.id);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await runAudit(runId, { callModel: reviewer });
    spy.mockRestore();
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run).toMatchObject({ status: "done", good: 1, errors: 1 });
    const [failed] = await db.select().from(auditResults).where(eq(auditResults.question, "Empty"));
    expect(failed).toMatchObject({ verdict: "error", answer: "", page: null });
    expect(failed.costMicros).toBeGreaterThan(0);
  });

  it("the 11th run in a day is refused", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const now = new Date("2026-12-23T10:00:00Z");
    for (let i = 0; i < 10; i++) {
      const runId = await started(site.id, owner.id, now);
      await db.update(auditRuns).set({ status: "done" }).where(eq(auditRuns.id, runId));
    }
    expect(await startAudit(site.id, owner.id, { now })).toEqual({ error: "You can run 10 audits a day. Try again tomorrow." });
  });

  it("refuses a second run while one is in progress, but not after it finished or went stale", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const now = new Date();
    const first = await started(site.id, owner.id, now);
    expect(await startAudit(site.id, owner.id, { now })).toEqual({ error: RUN_ERRORS.inProgress });
    await db.update(auditRuns).set({ status: "running", startedAt: now }).where(eq(auditRuns.id, first));
    expect(await startAudit(site.id, owner.id, { now })).toEqual({ error: RUN_ERRORS.inProgress });
    expect(await db.select().from(auditRuns)).toHaveLength(1);
    expect(enqueuedJobs()).toHaveLength(1);

    // Stale: its job is long gone, so it doesn't hold the site up.
    const later = new Date(now.getTime() + (RUN_STALE_SECONDS + 1) * 1000);
    const second = await started(site.id, owner.id, later);
    await db.update(auditRuns).set({ status: "done" }).where(eq(auditRuns.id, second));
    await started(site.id, owner.id, later);
    expect(await db.select().from(auditRuns)).toHaveLength(3);
  });

  it("refuses a site with no active questions", async () => {
    const { site, owner } = await setup();
    expect(await startAudit(site.id, owner.id)).toEqual({ error: "Add at least one question first." });
    expect(enqueuedJobs()).toEqual([]);
  });

  it("keeps the last 20 runs", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const old = await db
      .insert(auditRuns)
      .values(
        Array.from({ length: 20 }, (_, i) => ({
          siteId: site.id,
          startedBy: owner.id,
          status: "done" as const,
          settings: { answerStyle: "balanced", personality: "friendly", personalityNotes: "", guardrails: "", chatModel: "m", sourceWeight: 0 } as never,
          createdAt: new Date(Date.UTC(2026, 11, 1 + i)),
        })),
      )
      .returning();
    const oldest = old[0];
    await db.insert(auditResults).values({ runId: oldest.id, question: "q", verdict: "good" });
    const runId = await started(site.id, owner.id, new Date("2026-12-23T10:00:00Z"));
    const runs = await db.select({ id: auditRuns.id }).from(auditRuns);
    expect(runs).toHaveLength(20);
    expect(runs.map((r) => r.id)).toContain(runId);
    expect(runs.map((r) => r.id)).not.toContain(oldest.id);
    expect(await db.select().from(auditResults)).toEqual([]);
  });

  it("compareRuns counts fixed and new problems, honouring owner verdicts", () => {
    type R = AuditRunView["results"][number];
    const r = (caseId: string | null, verdict: R["verdict"], ownerVerdict: R["ownerVerdict"] = null) => ({ caseId, verdict, ownerVerdict }) as R;
    const view = (results: R[]) => ({ results }) as AuditRunView;
    const previous = view([
      r("a", "problem"),
      r("b", "good"),
      r("c", "problem"),
      r("d", "good", "problem"),
      r("e", "error"),
      r("f", "good"),
      r("g", "problem"),
    ]);
    const current = view([
      r("a", "good"), // fixed
      r("b", "problem"), // new problem
      r("c", "problem", "good"), // fixed by the owner's verdict
      r("d", "good"), // the owner called it a problem before: fixed
      r("e", "problem"), // was an error: neither
      r("f", "error"), // is an error: neither
      r("g", "problem"), // still a problem
      r("h", "problem"), // a new case: new problem
      r(null, "problem"), // its case was deleted: not in the previous run, so new
      r("i", "good"), // a new case that is fine: neither
    ]);
    // New problems: b, e, h and the deleted case.
    expect(compareRuns(current, previous)).toEqual({ fixed: 3, newProblems: 4 });
    expect(compareRuns(current, null)).toEqual({ fixed: 0, newProblems: 0 });
  });

  it("latestRuns returns the newest run and the newest finished run before it", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const first = await started(site.id, owner.id, new Date("2026-12-23T08:00:00Z"));
    await runAudit(first, { callModel: reviewer });
    const failed = await started(site.id, owner.id, new Date("2026-12-23T09:00:00Z"));
    await db.update(auditRuns).set({ status: "failed" }).where(eq(auditRuns.id, failed));
    const queued = await started(site.id, owner.id, new Date("2026-12-23T10:00:00Z"));
    const now = new Date("2026-12-23T10:05:00Z");
    let runs = await latestRuns(site.id, { now });
    expect(runs.current).toMatchObject({ id: queued, status: "queued", results: [] });
    expect(runs.previous?.id).toBe(first);
    expect(runs.previous?.results).toHaveLength(1);

    await runAudit(queued, { callModel: reviewer });
    runs = await latestRuns(site.id, { now });
    expect(runs.current).toMatchObject({ id: queued, status: "done" });
    expect(runs.current?.results).toHaveLength(1);
    expect(runs.previous?.id).toBe(first);
  });

  it("latestRuns fails a run still queued or running after its job's expiry", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const created = new Date("2026-12-23T10:00:00Z");
    const run = (status: "queued" | "running", createdAt: Date) => ({
      siteId: site.id,
      startedBy: owner.id,
      status,
      settings: { answerStyle: "sales", personality: "friendly", personalityNotes: "", guardrails: "", chatModel: "m", sourceWeight: 0 } as never,
      createdAt,
    });
    const [{ id: stuck }, { id: running }] = await db
      .insert(auditRuns)
      .values([run("queued", created), run("running", new Date("2026-12-23T10:01:00Z"))])
      .returning({ id: auditRuns.id });

    let runs = await latestRuns(site.id, { now: new Date(created.getTime() + 1799_000) });
    expect(runs.current).toMatchObject({ id: running, status: "running" });

    const later = new Date("2026-12-23T11:00:00Z");
    runs = await latestRuns(site.id, { now: later });
    expect(runs.current).toMatchObject({ id: running, status: "failed", finishedAt: later });
    const [old] = await db.select().from(auditRuns).where(eq(auditRuns.id, stuck));
    expect(old.status).toBe("failed");
  });

  it("a run failed as stale while its job still works stays failed and takes no more cases", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input({ question: "First?" }), input({ question: "Second?" })]);
    const runId = await started(site.id, owner.id);
    let reviews = 0;
    await runAudit(runId, {
      concurrency: 1,
      callModel: async (...a) => {
        reviews++;
        // The page looks long after the job's expiry and fails the run while this case is being reviewed.
        await latestRuns(site.id, { now: new Date(Date.now() + 2 * RUN_STALE_SECONDS * 1000) });
        return reviewer(...a);
      },
    });
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run.status).toBe("failed");
    expect(reviews).toBe(1);
    expect(await db.select().from(auditResults)).toHaveLength(1);
  });

  it("a run queued longer than the expiry but started recently is not failed as stale", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const runId = await started(site.id, owner.id, new Date(Date.now() - 2 * RUN_STALE_SECONDS * 1000));
    let seen: string | undefined;
    await runAudit(runId, {
      callModel: async (...a) => {
        seen = (await latestRuns(site.id)).current?.status;
        return reviewer(...a);
      },
    });
    expect(seen).toBe("running");
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run.status).toBe("done");
    expect(run.startedAt).toBeInstanceOf(Date);
  });

  it("a run whose account was blocked after it was queued fails without calling a model", async () => {
    const { account, site, owner } = await setup();
    await createCases(site.id, [input()]);
    const runId = await started(site.id, owner.id);
    await db.update(accounts).set({ removedAt: new Date() }).where(eq(accounts.id, account.id));
    let reviews = 0;
    await runAudit(runId, {
      callModel: async (...a) => {
        reviews++;
        return reviewer(...a);
      },
    });
    expect(requests).toEqual([]);
    expect(reviews).toBe(0);
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run.status).toBe("failed");
    expect(run.finishedAt).toBeInstanceOf(Date);
    expect(await db.select().from(auditResults)).toEqual([]);
    expect(await db.select().from(usageEvents)).toEqual([]);
  });

  it("a run is claimed once: a second delivery of the job does nothing", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    const runId = await started(site.id, owner.id);
    await Promise.all([runAudit(runId, { callModel: reviewer }), runAudit(runId, { callModel: reviewer })]);
    expect(requests).toHaveLength(1);
    expect(await db.select().from(auditResults)).toHaveLength(1);
  });

  it("a run that can't be queued is marked failed", async () => {
    const { site, owner } = await setup();
    await createCases(site.id, [input()]);
    queue.fail = true;
    await expect(startAudit(site.id, owner.id)).rejects.toThrow("queue down");
    const [run] = await db.select().from(auditRuns);
    expect(run.status).toBe("failed");
  });

  it("blocked account cannot start", async () => {
    const { site, owner } = await setup({ plan: "trial", trialEndsAt: new Date("2026-12-01T00:00:00Z") });
    await createCases(site.id, [input()]);
    expect(await startAudit(site.id, owner.id, { now: new Date("2026-12-23T10:00:00Z") })).toEqual({ error: AUDIT_ERRORS.blocked });
    expect(await db.select().from(auditRuns)).toEqual([]);
  });

  it("owner AI budget spent does not block", async () => {
    const { account, site, owner } = await setup();
    await createCases(site.id, [input()]);
    const now = new Date();
    await db.insert(monthlyUsage).values({ accountId: account.id, month: monthKey(now), ownerAiCostMicros: 999_999_999_999 });
    const runId = await started(site.id, owner.id, now);
    await runAudit(runId, { callModel: reviewer });
    const [run] = await db.select().from(auditRuns).where(eq(auditRuns.id, runId));
    expect(run).toMatchObject({ status: "done", good: 1 });
  });

  it("the owner's verdict is saved on their own site's results only, through the actions", async () => {
    const { account, site, owner } = await setup();
    await makeMembership(account.id, owner.id);
    current.user = { id: owner.id, email: owner.email };
    await createCases(site.id, [input()]);
    const out = await startAuditAction(site.id);
    if (!out.runId) throw new Error(out.error);
    await runAudit(out.runId, { callModel: reviewer });
    const [result] = await db.select().from(auditResults);
    expect(await setOwnerVerdictAction(site.id, result.id, "problem")).toEqual({ saved: true });
    expect((await latestRuns(site.id)).current?.results[0].ownerVerdict).toBe("problem");
    expect(await setOwnerVerdictAction(site.id, result.id, null)).toEqual({ saved: true });
    expect((await latestRuns(site.id)).current?.results[0].ownerVerdict).toBeNull();

    const other = await makeSite(account.id);
    expect(await setOwnerVerdictAction(other.id, result.id, "good")).toEqual({ error: "Result not found" });
    expect(await setOwnerVerdictAction(site.id, "not-a-uuid", "good")).toEqual({ error: "Result not found" });
    expect(await setOwnerVerdictAction(site.id, result.id, "meh" as never)).toEqual({ error: "Choose good or problem." });
  });

  it("someone without access to the site cannot start a run", async () => {
    const { site } = await setup();
    const stranger = await makeUser();
    current.user = { id: stranger.id, email: stranger.email };
    await createCases(site.id, [input()]);
    await expect(startAuditAction(site.id)).rejects.toThrow();
    expect(await db.select().from(auditRuns)).toEqual([]);
  });

  it("liveBotBlocked reflects the visitor bot's quota", async () => {
    const live = await setup();
    expect(await liveBotBlocked(live.site.id)).toBe(false);
    const expired = await setup({ plan: "trial", trialEndsAt: new Date("2020-01-01T00:00:00Z") });
    expect(await liveBotBlocked(expired.site.id)).toBe(true);
  });
});
