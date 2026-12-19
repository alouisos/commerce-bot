// Every email a site sends to a person goes through here, so its bounces and complaints can be counted.
import { db } from "@/db/client";
import { emailSends, type EmailSend } from "@/db/schema";
import { sendMail, type OutgoingEmail } from "./provider";

/** Sends one email for a site and records it (without the address). Rejects when the provider fails. */
export async function sendSiteMail(
  siteId: string,
  kind: EmailSend["kind"],
  msg: OutgoingEmail,
  now: Date = new Date(),
): Promise<{ id: string | null }> {
  const res = await sendMail(msg);
  try {
    await db
      .insert(emailSends)
      .values({ siteId, kind, providerId: res.id, sentAt: now })
      .onConflictDoNothing({ target: emailSends.providerId });
  } catch (err) {
    // The email is out: a failed record must not make the caller send it again.
    console.error("email send record failed", { siteId }, err);
  }
  return res;
}
