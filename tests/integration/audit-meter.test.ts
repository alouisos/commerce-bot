import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { usageEvents } from "@/db/schema";
import { resetDb } from "../helpers/db";
import { makeAccount, makeSite } from "../helpers/factories";
import { getMonthUsage, OWNER_KINDS, recordAuditUsage } from "@/lib/usage/meter";
import { auditBlocked } from "@/lib/audit/gate";

beforeEach(async () => {
  await resetDb();
});

const usage = { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("audit metering", () => {
  it("records audit usage as an event and never in monthly usage", async () => {
    const account = await makeAccount({ plan: "starter" });
    const site = await makeSite(account.id);
    const cost = await recordAuditUsage({ accountId: account.id, siteId: site.id, model: "claude-sonnet-5-5", usage });
    expect(cost).toBeGreaterThan(0);
    const events = await db.select().from(usageEvents);
    expect(events).toMatchObject([{ kind: "audit", costMicros: cost }]);
    expect(await getMonthUsage(account.id)).toEqual({ conversations: 0, aiCostMicros: 0, ownerAiCostMicros: 0, emails: 0 });
    expect(OWNER_KINDS).not.toContain("audit");
  });

  it("auditBlocked: expired trial or removed account blocks; a spent owner budget does not", async () => {
    const now = new Date("2026-12-23T10:00:00Z");
    const live = await makeAccount({ plan: "trial", trialEndsAt: new Date("2027-01-10T00:00:00Z") });
    const expired = await makeAccount({ plan: "trial", trialEndsAt: new Date("2026-12-01T00:00:00Z") });
    const paid = await makeAccount({ plan: "starter" });
    expect(auditBlocked(live, now)).toBe(false);
    expect(auditBlocked(expired, now)).toBe(true);
    expect(auditBlocked(paid, now)).toBe(false);
    expect(auditBlocked({ ...paid, removedAt: new Date("2026-12-20T00:00:00Z") }, now)).toBe(true);
    // A spent owner budget (owner_ai_cost_micros above the ceiling) is not a reason to block audits.
    const { monthlyUsage } = await import("@/db/schema");
    await db.insert(monthlyUsage).values({ accountId: paid.id, month: "2026-12", ownerAiCostMicros: 999_999_999_999 });
    expect(auditBlocked(paid, now)).toBe(false);
  });
});
