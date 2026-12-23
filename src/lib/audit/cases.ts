import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { auditCases, kbSources, sites } from "@/db/schema";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { LIMITS } from "@/shared/widget-protocol";

export const MAX_ACTIVE_CASES = 50;
export const CASE_CAP_ERROR = "A test set holds at most 50 questions. Archive some first.";
const MAX_HISTORY_TURNS = 6;
const TURN_MAX_CHARS = 20_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const turnSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().trim().min(1, "Earlier messages cannot be empty.").max(TURN_MAX_CHARS, "An earlier message is too long."),
});

export const caseInputSchema = z.object({
  history: z
    .array(turnSchema)
    .max(MAX_HISTORY_TURNS, "A test question can carry at most 6 earlier messages.")
    .refine((turns) => turns.every((t, i) => t.role === (i % 2 === 0 ? "user" : "assistant")), {
      message: "Earlier messages must alternate, starting with the visitor.",
    })
    .refine((turns) => turns.length % 2 === 0, {
      message: "Earlier messages must end with the bot's reply.",
    }),
  question: z
    .string()
    .trim()
    .min(1, "Write the question to ask.")
    .max(LIMITS.messageMaxChars, `A question can be at most ${LIMITS.messageMaxChars} characters.`),
  pageSourceId: z.string().uuid().nullable(),
  expectation: z.string().trim().max(500, "What a good answer looks like can be at most 500 characters."),
  origin: z.enum(["suggested", "visitor", "owner", "fix"]),
});

export type CaseInput = z.infer<typeof caseInputSchema>;
export type AuditCase = typeof auditCases.$inferSelect;

function parse(input: CaseInput): CaseInput {
  const result = caseInputSchema.safeParse(input);
  if (!result.success) throw new ValidationError(result.error.issues[0].message);
  return result.data;
}

/** Every page a case is set on must be one of this site's ready, non-excluded pages. */
async function assertPages(siteId: string, inputs: CaseInput[]): Promise<void> {
  const ids = [...new Set(inputs.map((i) => i.pageSourceId).filter((x): x is string => x !== null))];
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: kbSources.id })
    .from(kbSources)
    .where(
      and(
        inArray(kbSources.id, ids),
        eq(kbSources.siteId, siteId),
        eq(kbSources.kind, "page"),
        eq(kbSources.status, "ready"),
        eq(kbSources.excluded, false),
      ),
    );
  if (rows.length !== ids.length) throw new ValidationError("That page is not one of this site's pages.");
}

export async function listCases(siteId: string): Promise<AuditCase[]> {
  return db
    .select()
    .from(auditCases)
    .where(and(eq(auditCases.siteId, siteId), isNull(auditCases.archivedAt)))
    .orderBy(asc(auditCases.createdAt), asc(auditCases.id));
}

/** Saves a batch all or nothing; past 50 active cases none of it is saved. */
export async function createCases(siteId: string, inputs: CaseInput[]): Promise<AuditCase[]> {
  const parsed = inputs.map(parse);
  if (parsed.length === 0) return [];
  await assertPages(siteId, parsed);
  return db.transaction(async (tx) => {
    // Lock the site row so two saves at once cannot both slip under the cap.
    await tx.select({ id: sites.id }).from(sites).where(eq(sites.id, siteId)).for("update");
    const [{ n }] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(auditCases)
      .where(and(eq(auditCases.siteId, siteId), isNull(auditCases.archivedAt)));
    if (n + parsed.length > MAX_ACTIVE_CASES) {
      throw new ValidationError(CASE_CAP_ERROR);
    }
    // One statement gives every row the same default time; stagger them so the batch keeps its order.
    const [{ now }] = await tx.execute<{ now: Date }>(sql`select now() as now`);
    const base = new Date(now).getTime();
    return tx
      .insert(auditCases)
      .values(parsed.map((p, i) => ({ siteId, ...p, createdAt: new Date(base + i) })))
      .returning();
  });
}

export async function updateCase(siteId: string, caseId: string, input: CaseInput): Promise<AuditCase> {
  const parsed = parse(input);
  if (!UUID_RE.test(caseId)) throw new NotFoundError("Question not found");
  await assertPages(siteId, [parsed]);
  const [row] = await db
    .update(auditCases)
    .set({ ...parsed, updatedAt: new Date() })
    .where(and(eq(auditCases.id, caseId), eq(auditCases.siteId, siteId), isNull(auditCases.archivedAt)))
    .returning();
  if (!row) throw new NotFoundError("Question not found");
  return row;
}

export async function archiveCase(siteId: string, caseId: string): Promise<void> {
  if (!UUID_RE.test(caseId)) throw new NotFoundError("Question not found");
  const [row] = await db
    .update(auditCases)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(auditCases.id, caseId), eq(auditCases.siteId, siteId)))
    .returning({ id: auditCases.id });
  if (!row) throw new NotFoundError("Question not found");
}
