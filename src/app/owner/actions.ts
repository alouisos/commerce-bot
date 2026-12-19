"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { notFound } from "next/navigation";
import { db } from "@/db/client";
import { accounts } from "@/db/schema";
import { isPlatformOwner } from "@/lib/access";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { cancelInvite, createInvite, INVITE_PLANS, resendInvite, type InvitePlan } from "@/lib/invites";
import { parseLimitsForm, setAccountLimits, setTrialEnd } from "@/lib/limits";
import { resumeSending } from "@/lib/email/reputation";
import { removeAccount, restoreAccount } from "@/lib/owner/accounts";
import { isUuid } from "@/lib/widget/conversation";
import { PLAN_LIMITS, type PlanId } from "@/lib/plans";
import { requireUser } from "@/lib/session";

export async function setAccountPlan(accountId: string, plan: PlanId): Promise<void> {
  const user = await requireUser();
  if (!isPlatformOwner(user)) throw new NotFoundError();
  if (!Object.prototype.hasOwnProperty.call(PLAN_LIMITS, plan)) throw new ValidationError("Unknown plan");
  const set = plan === "trial" ? { plan } : { plan, trialEndsAt: null };
  const updated = await db.update(accounts).set(set).where(eq(accounts.id, accountId)).returning({ id: accounts.id });
  if (updated.length === 0) throw new NotFoundError("Account not found");
  revalidatePath("/owner");
}

export type OwnerFormState = { error?: string; saved?: boolean };

async function requireOwner() {
  const user = await requireUser();
  if (!isPlatformOwner(user)) notFound();
  return user;
}

/** The Limits form on an account's owner page: overrides over the plan, and a trial's end date. */
export async function saveLimitsAction(accountId: string, _prev: OwnerFormState, formData: FormData): Promise<OwnerFormState> {
  await requireOwner();
  try {
    await setAccountLimits(accountId, parseLimitsForm(formData));
    const trialEnd = String(formData.get("trialEndsOn") ?? "").trim();
    if (trialEnd) await setTrialEnd(accountId, new Date(`${trialEnd}T23:59:59Z`));
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message };
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  revalidatePath(`/owner/accounts/${accountId}`);
  return { saved: true };
}

export async function inviteAction(_prev: OwnerFormState, formData: FormData): Promise<OwnerFormState> {
  await requireOwner();
  const plan = String(formData.get("plan") ?? "");
  if (!(INVITE_PLANS as readonly string[]).includes(plan)) return { error: "Choose a plan" };
  try {
    await createInvite({
      email: String(formData.get("email") ?? ""),
      accountName: String(formData.get("accountName") ?? ""),
      plan: plan as InvitePlan,
    });
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message };
    throw err;
  }
  revalidatePath("/owner");
  return { saved: true };
}

export async function resendInviteAction(inviteId: string): Promise<void> {
  await requireOwner();
  try {
    await resendInvite(inviteId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  revalidatePath("/owner");
}

export async function cancelInviteAction(inviteId: string): Promise<void> {
  await requireOwner();
  try {
    await cancelInvite(inviteId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  revalidatePath("/owner");
}

/** Removes a customer: their logins are deleted and their bot stops answering. Needs the account's name typed. */
export async function removeAccountAction(accountId: string, _prev: OwnerFormState, formData: FormData): Promise<OwnerFormState> {
  const owner = await requireOwner();
  const [account] = await db.select({ name: accounts.name }).from(accounts).where(eq(accounts.id, accountId));
  if (!account) notFound();
  if (String(formData.get("confirmName") ?? "").trim() !== account.name) return { error: "The name doesn't match." };
  try {
    await removeAccount(accountId, owner.id);
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message };
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  revalidatePath("/owner");
  return { saved: true };
}

export async function restoreAccountAction(accountId: string, _prev: OwnerFormState, formData: FormData): Promise<OwnerFormState> {
  await requireOwner();
  try {
    await restoreAccount(accountId, String(formData.get("email") ?? ""));
  } catch (err) {
    if (err instanceof ValidationError) return { error: err.message };
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  revalidatePath("/owner");
  return { saved: true };
}

/** Lets a site paused for its bounce or complaint rate send again. */
export async function resumeSendingAction(siteId: string, accountId: string): Promise<void> {
  await requireOwner();
  if (!isUuid(siteId)) notFound();
  await resumeSending(siteId);
  revalidatePath(`/owner/accounts/${accountId}`);
}
