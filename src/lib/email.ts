import { env } from "@/lib/env";
import { logUnsent, sendMail } from "@/lib/email/provider";

/** The bare address of EMAIL_FROM, which may be `Name <address>` or just the address. */
function fromAddress(from: string): string {
  const m = /<([^<>]+)>\s*$/.exec(from);
  return (m ? m[1] : from).trim();
}

/** A display name safe inside a quoted From header: no quotes, backslashes, newlines or control characters. */
function cleanDisplayName(name: string): string {
  return name
    .replace(/[\p{Cc}\u2028\u2029"\\]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The platform's own notifications (password reset, lead alerts, booking requests), sent from EMAIL_FROM.
 * `fromName` replaces EMAIL_FROM's display name (e.g. a clinic's name on a visitor's booking confirmation).
 */
export async function sendEmail(msg: {
  to: string;
  subject: string;
  text: string;
  headers?: Record<string, string>;
  fromName?: string;
}): Promise<void> {
  const { fromName, ...rest } = msg;
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) {
    logUnsent(rest);
    return;
  }
  const name = fromName === undefined ? "" : cleanDisplayName(fromName);
  const from = name ? `"${name}" <${fromAddress(env.EMAIL_FROM)}>` : env.EMAIL_FROM;
  await sendMail({ from, ...rest });
}
