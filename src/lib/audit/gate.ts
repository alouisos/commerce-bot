import type { Account } from "@/db/schema";
import { planStatus } from "@/lib/plans";

export const AUDIT_ERRORS = {
  blocked: "Audits are unavailable: this account's trial has ended.",
  rate: "Too many audit requests. Try again in a few minutes.",
  unreachable: "The model could not be reached. Try again.",
} as const;

/** Audits are refused once the trial is over or the account is removed. A spent owner budget does not block them. */
export function auditBlocked(account: Account, now: Date = new Date()): boolean {
  return planStatus(account, now).expired || account.removedAt !== null;
}
