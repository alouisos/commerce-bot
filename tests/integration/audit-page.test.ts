import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const current = vi.hoisted(() => ({ user: { id: "", email: "", emailVerified: true } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: () => {} }),
}));
// The poller renders nothing; a marker shows whether the page asked for polling.
vi.mock("@/components/Poller", () => ({
  Poller: ({ active }: { active: boolean }) => createElement("div", { "data-poller": String(active) }),
}));

import { db } from "@/db/client";
import { auditChanges, auditResults, auditRuns } from "@/db/schema";
import { createCases, type CaseInput } from "@/lib/audit/cases";
import { AUDIT_ERRORS } from "@/lib/audit/gate";
import type { LeverSnapshot } from "@/lib/audit/types";
import AuditPage from "@/app/app/sites/[siteId]/audit/page";
import { CaseEditor, SuggestionReview } from "@/app/app/sites/[siteId]/audit/test-set";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeUser } from "../helpers/factories";

beforeEach(resetDb);

const snapshot: LeverSnapshot = {
  answerStyle: "factual",
  personality: "expert",
  personalityNotes: "Talks like a salon friend.",
  guardrails: "Never mention discounts.",
  chatModel: "claude-haiku-5-5",
  sourceWeight: 0,
};

const caseInput = (question: string, over: Partial<CaseInput> = {}): CaseInput => ({
  history: [],
  question,
  pageSourceId: null,
  expectation: "",
  origin: "owner",
  ...over,
});

async function setup(account?: Awaited<ReturnType<typeof makeAccount>>) {
  const acc = account ?? (await makeAccount({ plan: "starter" }));
  const site = await makeSite(acc.id, { guardrails: "Never mention discounts." });
  const owner = await makeUser();
  await makeMembership(acc.id, owner.id);
  current.user = { id: owner.id, email: owner.email, emailVerified: true };
  return { account: acc, site, owner };
}

async function makeRun(
  siteId: string,
  status: "queued" | "running" | "done" | "failed",
  results: (Partial<typeof auditResults.$inferInsert> & { question: string; verdict: "good" | "problem" | "error" })[],
  opts: { total?: number; createdAt?: Date } = {},
) {
  const [run] = await db
    .insert(auditRuns)
    .values({
      siteId,
      startedBy: "someone",
      status,
      settings: snapshot,
      total: opts.total ?? results.length,
      good: results.filter((r) => r.verdict === "good").length,
      problems: results.filter((r) => r.verdict === "problem").length,
      createdAt: opts.createdAt ?? new Date(),
      finishedAt: status === "done" || status === "failed" ? new Date() : null,
    })
    .returning();
  if (results.length > 0) await db.insert(auditResults).values(results.map((r) => ({ runId: run.id, ...r })));
  return run;
}

const render = async (siteId: string) =>
  renderToStaticMarkup(await AuditPage({ params: Promise.resolve({ siteId }) } as never));

describe("the audit page", () => {
  it("empty site shows how to start: suggest or add questions", async () => {
    const { site } = await setup();
    const html = await render(site.id);
    expect(html).toContain('<h2 class="text-2xl">Audit</h2>');
    expect(html).toContain("let an AI reviewer flag answers");
    expect(html).toContain("Suggest questions");
    expect(html).toContain("Add a question");
    expect(html).toContain("No saved questions yet");
    expect(html).not.toContain("Run audit");
    expect(html).toContain('data-poller="false"');
  });

  it("problems render before good results, with findings and the levers snapshot", async () => {
    const { site } = await setup();
    const [crete, never] = await createCases(site.id, [
      caseInput("Do you ship to Crete?"),
      caseInput("No, never.", {
        history: [
          { role: "user", content: "Do I need the whole range?" },
          { role: "assistant", content: "Have you coloured your hair?" },
        ],
      }),
    ]);
    // The previous run: Crete was a problem then, the hair question was fine.
    await makeRun(
      site.id,
      "done",
      [
        { caseId: crete.id, question: "Do you ship to Crete?", verdict: "problem" },
        { caseId: never.id, question: "No, never.", verdict: "good" },
      ],
      { createdAt: new Date(Date.now() - 86_400_000) },
    );
    await makeRun(site.id, "done", [
      { caseId: crete.id, question: "Do you ship to Crete?", answer: "Yes, we ship to all Greek islands.", verdict: "good" },
      {
        caseId: never.id,
        question: "No, never.",
        history: [
          { role: "user", content: "Do I need the whole range?" },
          { role: "assistant", content: "Have you coloured your hair?" },
        ],
        answer: "Then you **don't need** the whole product line.",
        verdict: "problem",
        findings: [{ kind: "talks_out_of_products", explanation: "It talks her out of the care routine for healthy hair." }],
        likelyCause: "shop_rules",
        sources: [
          { title: "Care routine", url: null, origin: "knowledge", score: 0.9, relative: 1, passage: "Shampoo, mask, oil.", truncated: false },
        ],
        page: { title: "Home", url: "https://example.com/", passage: "Welcome", truncated: false },
      },
    ]);

    const html = await render(site.id);
    expect(html.indexOf("It talks her out of the care routine")).toBeGreaterThan(-1);
    expect(html.indexOf("No, never.")).toBeLessThan(html.indexOf("Yes, we ship to all Greek islands."));
    expect(html).toContain("<strong>don&#x27;t need</strong>");
    expect(html).toContain("Earlier messages (2)");
    expect(html).toContain("Have you coloured your hair?");
    // The comparison with the previous finished run.
    expect(html).toContain("1 fixed, 1 new problem since the last run");
    // What shaped this answer: the run's levers, each with an Edit link, and the passages.
    expect(html).toContain("What shaped this answer");
    expect(html).toContain("Strictly factual");
    expect(html).toContain("Sticks to what your website and knowledge base say");
    expect(html).toContain("Expert");
    expect(html).toContain("Talks like a salon friend.");
    expect(html).toContain("Never mention discounts.");
    expect(html).toContain("Claude Haiku 5.5");
    expect(html).toContain('href="#lever-guardrails"');
    expect(html).toContain("What the assistant was given (2)");
    // The likely cause links to the lever behind it.
    expect(html).toContain('Likely cause: <a href="#lever-guardrails">your guardrails</a>.');
    expect(html).toContain("Shampoo, mask, oil.");
    // Verdict override and the fix entry point.
    expect(html).toContain("This is fine");
    expect(html).toContain("This is wrong");
    expect(html).toContain("Suggest a fix");
    expect(html).toContain("Run audit");
  });

  it("a running audit shows progress and a poller", async () => {
    const { site } = await setup();
    const [a] = await createCases(site.id, [caseInput("Do you ship to Crete?"), caseInput("Is it vegan?"), caseInput("Price?")]);
    await makeRun(site.id, "running", [{ caseId: a.id, question: "Do you ship to Crete?", verdict: "good" }], { total: 3 });
    const html = await render(site.id);
    expect(html).toContain("1 of 3");
    expect(html).toContain('data-poller="true"');
    expect(html).not.toContain("since the last run");
  });

  it("a failed run shows a short notice and lets the owner run again", async () => {
    const { site } = await setup();
    await createCases(site.id, [caseInput("Do you ship to Crete?")]);
    await makeRun(site.id, "failed", []);
    const html = await render(site.id);
    expect(html).toContain("The last audit stopped before it finished");
    expect(html).toContain("Run audit");
    expect(html).toContain('data-poller="false"');
  });

  it("blocked account sees the notice and no Run button", async () => {
    const account = await makeAccount({ plan: "trial", trialEndsAt: new Date("2026-01-01T00:00:00Z") });
    const { site } = await setup(account);
    await createCases(site.id, [caseInput("Do you ship to Crete?")]);
    const html = await render(site.id);
    expect(html).toContain(AUDIT_ERRORS.blocked.replace("'", "&#x27;"));
    expect(html).toContain(
      "Your live bot is paused this month, so visitors currently get your fallback message, not these answers.",
    );
    expect(html).not.toContain("Run audit");
  });

  it("lists recent changes with Undo and the levers to edit", async () => {
    const { site, owner } = await setup();
    await db.insert(auditChanges).values({
      siteId: site.id,
      userId: owner.id,
      lever: "guardrails",
      before: "Never mention discounts.",
      after: "Never mention discounts.\nRecommend the care routine for healthy hair.",
    });
    await db.insert(auditChanges).values({ siteId: site.id, userId: owner.id, lever: "chatModel", before: null, after: "claude-haiku-5-5" });
    const html = await render(site.id);
    expect(html).toContain("Recent changes");
    expect(html).toContain("Undo");
    expect(html).toContain('id="lever-guardrails"');
    expect(html).toContain("/ 2,000");
    expect(html).toContain("Add a fact");
    expect(html).toContain('id="add-fact"');
    // A site that was on the server's default model reads so, not "none".
    expect(html).toContain("Model: the default model → Claude Haiku 5.5");
  });

  it("another user's site is not found", async () => {
    const { site } = await setup();
    const stranger = await makeUser();
    current.user = { id: stranger.id, email: stranger.email, emailVerified: true };
    await expect(render(site.id)).rejects.toThrow("NEXT_NOT_FOUND");
  });
});

describe("the question editors", () => {
  const editor = (history: CaseInput["history"]) =>
    renderToStaticMarkup(
      createElement(CaseEditor, {
        title: "Add a question",
        initial: caseInput("Which shampoo?", { history }),
        pages: [],
        messageMax: 2000,
        onSave: async () => null,
        onCancel: () => {},
      }),
    );

  it("asks for earlier messages that end with the bot's reply, and won't save until they do", () => {
    const odd = editor([{ role: "user", content: "Do I need the whole range?" }]);
    expect(odd.replace(/\s+/g, " ")).toContain("starting with the visitor and ending with the bot&#x27;s reply, up to 6.");
    expect(odd).toContain("The earlier messages must end with the bot&#x27;s reply: add it, or remove the last message.");
    expect(odd).toMatch(/<button type="button" class="btn-primary" disabled=""[^>]*>Save question<\/button>/);
    expect(odd).toContain("Add the bot&#x27;s reply");

    const even = editor([
      { role: "user", content: "Do I need the whole range?" },
      { role: "assistant", content: "Have you coloured your hair?" },
    ]);
    expect(even).not.toContain("The earlier messages must end");
    expect(even).toMatch(/<button type="button" class="btn-primary"[^>]*>Save question<\/button>/);
    expect(even).not.toMatch(/disabled=""[^>]*>Save question/);
  });

  it("names each suggestion's Keep checkbox after its question", () => {
    const html = renderToStaticMarkup(
      createElement(SuggestionReview, {
        siteId: "00000000-0000-4000-8000-000000000000",
        suggestions: [{ input: caseInput("Do you ship to Crete?"), keep: true }],
        setSuggestions: () => {},
        room: 50,
        pages: [],
        messageMax: 2000,
        onDone: () => {},
      }),
    );
    expect(html).toContain('<span class="sr-only">Keep: Do you ship to Crete?</span>');
  });
});
