"use server";

import { revalidatePath } from "next/cache";
import { setOwnerVerdict, startAudit } from "@/lib/audit/run";
import { NotFoundError } from "@/lib/errors";
import { authorizeSite } from "./authorize";

export type RunActionState = { error?: string; runId?: string; saved?: boolean };

export async function startAuditAction(siteId: string): Promise<RunActionState> {
  const { userId } = await authorizeSite(siteId);
  const out = await startAudit(siteId, userId);
  if ("error" in out) return { error: out.error };
  revalidatePath(`/app/sites/${siteId}/audit`);
  return { runId: out.runId };
}

export async function setOwnerVerdictAction(
  siteId: string,
  resultId: string,
  verdict: "good" | "problem" | null,
): Promise<RunActionState> {
  await authorizeSite(siteId);
  if (verdict !== null && verdict !== "good" && verdict !== "problem") return { error: "Choose good or problem." };
  try {
    await setOwnerVerdict(siteId, resultId, verdict);
  } catch (err) {
    if (err instanceof NotFoundError) return { error: err.message };
    throw err;
  }
  revalidatePath(`/app/sites/${siteId}/audit`);
  return { saved: true };
}
