"use server";

import { revalidatePath } from "next/cache";
import { archiveCase, createCases, updateCase, type CaseInput } from "@/lib/audit/cases";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { authorizeSite } from "./authorize";

export type CaseActionState = { error?: string; saved?: boolean };

async function run(siteId: string, fn: () => Promise<unknown>): Promise<CaseActionState> {
  try {
    await fn();
  } catch (err) {
    if (err instanceof ValidationError || err instanceof NotFoundError) return { error: err.message };
    throw err;
  }
  revalidatePath(`/app/sites/${siteId}/audit`);
  return { saved: true };
}

export async function saveCasesAction(siteId: string, cases: CaseInput[]): Promise<CaseActionState> {
  await authorizeSite(siteId);
  return run(siteId, async () => {
    // Anything but a list (a tampered request) is a validation error, not a TypeError.
    if (!Array.isArray(cases)) throw new ValidationError("Choose the questions to save.");
    return createCases(siteId, cases);
  });
}

export async function updateCaseAction(siteId: string, caseId: string, input: CaseInput): Promise<CaseActionState> {
  await authorizeSite(siteId);
  return run(siteId, () => updateCase(siteId, caseId, input));
}

export async function archiveCaseAction(siteId: string, caseId: string): Promise<CaseActionState> {
  await authorizeSite(siteId);
  return run(siteId, () => archiveCase(siteId, caseId));
}
