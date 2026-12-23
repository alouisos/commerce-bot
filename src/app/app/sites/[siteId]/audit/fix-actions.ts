"use server";

import { revalidatePath } from "next/cache";
import {
  addFact,
  applyFix,
  previewFix,
  rerunCase,
  saveLevers,
  suggestFix,
  undoChange,
  type FixPreview,
  type ProposedFix,
} from "@/lib/audit/fix";
import { NotFoundError, PlanLimitError, ValidationError } from "@/lib/errors";
import type { LeversInput } from "@/lib/site-settings";
import { authorizeSite } from "./authorize";

type Failure = { error: string };

/**
 * A validation, plan-limit (a fact past the storage limit) or not-found error becomes the message for the
 * page; anything else is a real failure.
 */
async function guarded<T>(fn: () => Promise<T | Failure>): Promise<T | Failure> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ValidationError || err instanceof PlanLimitError || err instanceof NotFoundError) {
      return { error: err.message };
    }
    throw err;
  }
}

const refresh = (siteId: string) => revalidatePath(`/app/sites/${siteId}/audit`);

/** Edits answer style, personality and notes, guardrails or the model in place, with Settings' rules. */
export async function saveLeversAction(siteId: string, input: LeversInput): Promise<{ saved: true } | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(async () => {
    await saveLevers(siteId, userId, input);
    refresh(siteId);
    return { saved: true as const };
  });
}

/** The inline "Add a fact": a text knowledge source that can be undone from the audit page. */
export async function addFactAction(
  siteId: string,
  input: { title: string; text: string },
): Promise<{ saved: true; changeId: string } | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(async () => {
    const { changeId } = await addFact(siteId, userId, { title: String(input?.title ?? ""), text: String(input?.text ?? "") });
    refresh(siteId);
    return { saved: true as const, changeId };
  });
}

export async function suggestFixAction(siteId: string, resultId: string, ownerWords: string): Promise<{ fix: ProposedFix } | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(async () => {
    const out = await suggestFix(siteId, userId, resultId, String(ownerWords ?? ""));
    return "error" in out ? out : { fix: out };
  });
}

export async function previewFixAction(siteId: string, resultId: string, fix: ProposedFix): Promise<FixPreview | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(() => previewFix(siteId, userId, resultId, fix));
}

export async function applyFixAction(
  siteId: string,
  resultId: string,
  fix: ProposedFix,
  expectation: string,
): Promise<{ changeId: string } | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(async () => {
    const out = await applyFix(siteId, userId, resultId, fix, String(expectation ?? ""));
    if (!("error" in out)) refresh(siteId);
    return out;
  });
}

export async function undoChangeAction(siteId: string, changeId: string): Promise<{ saved: true } | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(async () => {
    const out = await undoChange(siteId, userId, changeId);
    if (out) return out;
    refresh(siteId);
    return { saved: true as const };
  });
}

/** One result's question answered and reviewed again with the current settings; no run is made. */
export async function rerunCaseAction(siteId: string, resultId: string): Promise<FixPreview | Failure> {
  const { userId } = await authorizeSite(siteId);
  return guarded(() => rerunCase(siteId, userId, resultId));
}
