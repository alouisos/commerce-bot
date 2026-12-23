import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db/client";
import { auditCases } from "@/db/schema";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { archiveCase, caseInputSchema, createCases, listCases, updateCase, type CaseInput } from "@/lib/audit/cases";
import { resetDb } from "../helpers/db";
import { makeAccount, makeMembership, makeSite, makeSource, makeUser } from "../helpers/factories";

const current = vi.hoisted(() => ({ user: { id: "", email: "" } }));
vi.mock("@/lib/session", () => ({ requireUser: async () => current.user }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { archiveCaseAction, saveCasesAction, updateCaseAction } from "@/app/app/sites/[siteId]/audit/case-actions";

beforeEach(async () => {
  await resetDb();
});

const input = (over: Partial<CaseInput> = {}): CaseInput => ({
  history: [],
  question: "Do I need the whole line?",
  pageSourceId: null,
  expectation: "",
  origin: "owner",
  ...over,
});

async function setup() {
  const account = await makeAccount();
  const site = await makeSite(account.id);
  return { account, site };
}

describe("audit cases", () => {
  it("rejects history that starts with the bot or does not alternate", () => {
    const bad1 = caseInputSchema.safeParse(input({ history: [{ role: "assistant", content: "Hi" }] }));
    expect(bad1.success).toBe(false);
    if (!bad1.success) expect(bad1.error.issues[0].message).toBe("Earlier messages must alternate, starting with the visitor.");
    const bad2 = caseInputSchema.safeParse(
      input({ history: [{ role: "user", content: "a" }, { role: "user", content: "b" }] }),
    );
    expect(bad2.success).toBe(false);
    const ok = caseInputSchema.safeParse(
      input({ history: [{ role: "user", content: " a " }, { role: "assistant", content: "b" }] }),
    );
    expect(ok.success && ok.data.history[0].content).toBe("a");
    const seven = Array.from({ length: 7 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "x" }) as const);
    expect(caseInputSchema.safeParse(input({ history: seven })).success).toBe(false);
    expect(caseInputSchema.safeParse(input({ question: "" })).success).toBe(false);
    expect(caseInputSchema.safeParse(input({ expectation: "x".repeat(501) })).success).toBe(false);
  });

  it("rejects earlier messages that end on a visitor turn", () => {
    const odd = caseInputSchema.safeParse(input({ history: [{ role: "user", content: "a" }] }));
    expect(odd.success).toBe(false);
    if (!odd.success) expect(odd.error.issues[0].message).toBe("Earlier messages must end with the bot's reply.");
    const three = caseInputSchema.safeParse(
      input({ history: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: "c" }] }),
    );
    expect(three.success).toBe(false);
    expect(caseInputSchema.safeParse(input({ history: [] })).success).toBe(true);
  });

  it("rejects a 51st active case and saves none of the batch", async () => {
    const { site } = await setup();
    await createCases(site.id, Array.from({ length: 49 }, (_, i) => input({ question: `q${i}` })));
    await expect(createCases(site.id, [input(), input({ question: "two" })])).rejects.toThrow(
      new ValidationError("A test set holds at most 50 questions. Archive some first."),
    );
    expect(await listCases(site.id)).toHaveLength(49);
    expect(await createCases(site.id, [input({ question: "fiftieth" })])).toHaveLength(1);
  });

  it("archived cases do not count toward 50", async () => {
    const { site } = await setup();
    const made = await createCases(site.id, Array.from({ length: 50 }, (_, i) => input({ question: `q${i}` })));
    await archiveCase(site.id, made[0].id);
    expect(await listCases(site.id)).toHaveLength(49);
    await createCases(site.id, [input({ question: "new" })]);
    expect(await listCases(site.id)).toHaveLength(50);
  });

  it("lists active cases oldest first and updates one", async () => {
    const { site } = await setup();
    const [a, b] = await createCases(site.id, [input({ question: "first" }), input({ question: "second" })]);
    const updated = await updateCase(site.id, a.id, input({ question: "first, edited", expectation: "Be brief" }));
    expect(updated).toMatchObject({ question: "first, edited", expectation: "Be brief" });
    expect((await listCases(site.id)).map((c) => c.id)).toEqual([a.id, b.id]);
  });

  it("a page from another site is rejected", async () => {
    const { account, site } = await setup();
    const other = await makeSite(account.id);
    const foreign = await makeSource(other.id, { kind: "page", url: "https://example.com/p" });
    const excluded = await makeSource(site.id, { kind: "page", excluded: true });
    const pending = await makeSource(site.id, { kind: "page", status: "pending" });
    const mine = await makeSource(site.id, { kind: "page", url: "https://example.com/mine" });
    for (const s of [foreign, excluded, pending]) {
      await expect(createCases(site.id, [input({ pageSourceId: s.id })])).rejects.toBeInstanceOf(ValidationError);
    }
    const [row] = await createCases(site.id, [input({ pageSourceId: mine.id })]);
    expect(row.pageSourceId).toBe(mine.id);
    await expect(updateCase(site.id, row.id, input({ pageSourceId: foreign.id }))).rejects.toBeInstanceOf(ValidationError);
    expect(await db.select().from(auditCases)).toHaveLength(1);
  });

  it("another site's case is not found", async () => {
    const { account, site } = await setup();
    const other = await makeSite(account.id);
    const [theirs] = await createCases(other.id, [input()]);
    await expect(updateCase(site.id, theirs.id, input())).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveCase(site.id, theirs.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(archiveCase(site.id, "not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("audit case actions", () => {
  it("save, update and archive for a member; plain errors come back", async () => {
    const { account, site } = await setup();
    const u = await makeUser();
    await makeMembership(account.id, u.id);
    current.user = { id: u.id, email: u.email };
    expect(await saveCasesAction(site.id, [input()])).toEqual({ saved: true });
    const [c] = await listCases(site.id);
    expect(await updateCaseAction(site.id, c.id, input({ question: "changed" }))).toEqual({ saved: true });
    expect(await saveCasesAction(site.id, [input({ question: "" })])).toEqual({ error: expect.any(String) });
    expect(await archiveCaseAction(site.id, c.id)).toEqual({ saved: true });
    expect(await listCases(site.id)).toHaveLength(0);
  });

  it("saving something that isn't a list of questions is a plain error", async () => {
    const { account, site } = await setup();
    const u = await makeUser();
    await makeMembership(account.id, u.id);
    current.user = { id: u.id, email: u.email };
    for (const bad of [null, "nope", { question: "q" }]) {
      expect(await saveCasesAction(site.id, bad as never)).toEqual({ error: "Choose the questions to save." });
    }
    expect(await listCases(site.id)).toHaveLength(0);
  });

  it("actions require site access", async () => {
    const { site } = await setup();
    const stranger = await makeUser();
    current.user = { id: stranger.id, email: stranger.email };
    await expect(saveCasesAction(site.id, [input()])).rejects.toThrow();
    await expect(updateCaseAction(site.id, site.id, input())).rejects.toThrow();
    await expect(archiveCaseAction(site.id, site.id)).rejects.toThrow();
    expect(await listCases(site.id)).toHaveLength(0);
  });
});
