// An appointment request from a booking-mode site's form: saved, then emailed to the clinic and the visitor.
import { and, count, eq, gt, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db/client";
import { bookings, type Booking } from "@/db/schema";
import { clinicEmail, bookingLanguage, visitorEmail } from "@/lib/bookings/emails";
import { bookingInputSchema } from "@/lib/bookings/input";
import { sendEmail } from "@/lib/email";
import { isAccountMemberEmail, ownerEmails } from "@/lib/leads";
import { hit } from "@/lib/usage/rate-limit";
import { appBaseUrl } from "@/lib/widget/config";
import { WidgetError, type WidgetSite } from "@/lib/widget/guard";

/** A visitor gets at most one confirmation email per site in this window. */
const VISITOR_EMAIL_WINDOW_MS = 24 * 3600_000;
/** An earlier request still sending its confirmation this recently counts as sent: two quick requests get one. */
const PENDING_WINDOW_MS = 2 * 60_000;
/** Confirmations per site in a rolling day: the form can't be turned into a mass mailer. */
const VISITOR_EMAILS_PER_SITE_PER_DAY = 100;

/**
 * Validates, rate-limits and saves the request. `sent` is the delivery of both emails: callers don't await it
 * (the visitor never waits on email); it never rejects, and failures are recorded on the booking's statuses.
 */
export async function createBooking(
  site: WidgetSite,
  body: unknown,
  ip: string,
  opts: { now?: Date } = {},
): Promise<{ id: string; sent: Promise<void> }> {
  if (site.purpose !== "booking") throw new WidgetError(409, "This site doesn't take appointment requests");
  const parsed = bookingInputSchema.safeParse(body);
  if (!parsed.success) throw new WidgetError(400, "Invalid request");
  const input = parsed.data;
  const now = opts.now ?? new Date();
  // Per session, plus per IP and per site: each request emails the clinic, so a script can't flood its inbox.
  if (
    !(await hit(`booking:${site.id}:${input.sid}`, 5, 3600, now)) ||
    !(await hit(`booking:ip:${ip}`, 30, 3600, now)) ||
    !(await hit(`booking:site:${site.id}`, 50, 3600, now))
  ) {
    throw new WidgetError(429, "Too many requests");
  }
  const [row] = await db
    .insert(bookings)
    .values({
      siteId: site.id,
      name: input.name,
      email: input.email,
      phone: input.phone,
      bestTime: input.bestTime,
      // The form shows Greek or English copy; the email is in the language the visitor read.
      language: bookingLanguage(input.language, "en"),
      createdAt: now,
    })
    .returning();
  const sent = deliver(site, row, now).catch((err) =>
    console.error("booking emails failed", { siteId: site.id, bookingId: row.id }, err),
  );
  return { id: row.id, sent };
}

async function deliver(widgetSite: WidgetSite, booking: Booking, now: Date): Promise<void> {
  // The bookings email is used only while it still belongs to a member of the account; otherwise the owners.
  const member = widgetSite.bookingsEmail ? await isAccountMemberEmail(widgetSite.accountId, widgetSite.bookingsEmail) : false;
  const site = member ? widgetSite : { ...widgetSite, bookingsEmail: null };
  const clinicEmailStatus = await sendClinic(site, booking);
  await db.update(bookings).set({ clinicEmailStatus }).where(eq(bookings.id, booking.id));
  const visitorEmailStatus = await sendVisitor(site, booking, now);
  await db.update(bookings).set({ visitorEmailStatus }).where(eq(bookings.id, booking.id));
}

async function sendClinic(site: WidgetSite, booking: Booking): Promise<"sent" | "failed"> {
  try {
    const mail = clinicEmail(site, booking, `${appBaseUrl()}/app/sites/${site.id}/bookings`);
    const to = site.bookingsEmail ? [site.bookingsEmail] : await ownerEmails(site.accountId);
    if (to.length === 0) throw new Error("No bookings email and no account owners");
    let failed = false;
    // Every owner is tried even if one address fails.
    for (const addr of to) {
      try {
        await sendEmail({ to: addr, ...mail });
      } catch (err) {
        failed = true;
        console.error("booking clinic email failed", { siteId: site.id, bookingId: booking.id }, err);
      }
    }
    return failed ? "failed" : "sent";
  } catch (err) {
    console.error("booking clinic email failed", { siteId: site.id, bookingId: booking.id }, err);
    return "failed";
  }
}

async function sendVisitor(site: WidgetSite, booking: Booking, now: Date): Promise<"sent" | "skipped" | "failed"> {
  try {
    const [recent] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(
        and(
          eq(bookings.siteId, site.id),
          eq(bookings.email, booking.email),
          ne(bookings.id, booking.id),
          or(
            and(eq(bookings.visitorEmailStatus, "sent"), gt(bookings.createdAt, new Date(now.getTime() - VISITOR_EMAIL_WINDOW_MS))),
            // An earlier request whose confirmation is on its way. Only earlier ones, so one of the two is sent.
            and(
              eq(bookings.visitorEmailStatus, "pending"),
              gt(bookings.createdAt, new Date(now.getTime() - PENDING_WINDOW_MS)),
              or(
                lt(bookings.createdAt, booking.createdAt),
                and(eq(bookings.createdAt, booking.createdAt), sql`${bookings.id} < ${booking.id}`),
              ),
            ),
          ),
        ),
      )
      .limit(1);
    if (recent) return "skipped";
    const [{ n }] = await db
      .select({ n: count() })
      .from(bookings)
      .where(
        and(
          eq(bookings.siteId, site.id),
          eq(bookings.visitorEmailStatus, "sent"),
          gt(bookings.createdAt, new Date(now.getTime() - VISITOR_EMAIL_WINDOW_MS)),
        ),
      );
    if (n >= VISITOR_EMAILS_PER_SITE_PER_DAY) return "skipped";
    await sendEmail({ to: booking.email, ...visitorEmail(site, booking), fromName: site.name });
    return "sent";
  } catch (err) {
    console.error("booking visitor email failed", { siteId: site.id, bookingId: booking.id }, err);
    return "failed";
  }
}
