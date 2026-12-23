"use server";

import type { CaseInput } from "@/lib/audit/cases";
import { suggestCases } from "@/lib/audit/suggest";
import { authorizeSite } from "./authorize";

/** About 20 proposed test questions for the owner to review. Nothing is saved here. */
export async function suggestCasesAction(
  siteId: string,
  language: string,
): Promise<{ cases: CaseInput[] } | { error: string }> {
  const { userId } = await authorizeSite(siteId);
  const result = await suggestCases(siteId, userId, { language: typeof language === "string" ? language : undefined });
  return Array.isArray(result) ? { cases: result } : result;
}
