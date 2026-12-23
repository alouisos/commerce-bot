// An appointment request from a booking-mode site's form: saved, then emailed to the clinic and the visitor.
import { and, eq, gt, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { bookings, type Booking } from "@/db/schema";
import { clinicEmail, bookingLanguage, siteBookingLanguage, visitorEmail } from "@/lib/bookings/emails";
import { bookingInputSchema } from "@/lib/bookings/input";
import { sendEmail } from "@/lib/email";
import { ownerEmails } from "@/lib/leads";
import { hit } from "@/lib/usage/rate-limit";
import { appBaseUrl } from "@/lib/widget/config";
import { WidgetError, type WidgetSite } from "@/lib/widget/guard";

/** A visitor gets at most one confirmation email per site in this window. */
const VISITOR_EMAIL_WINDOW_MS = 24 * 3600_000;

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
      language: bookingLanguage(input.language, siteBookingLanguage(site)),
      createdAt: now,
    })
    .returning();
  const sent = deliver(site, row, now).catch((err) =>
    console.error("booking emails failed", { siteId: site.id, bookingId: row.id }, err),
  );
  return { id: row.id, sent };
}

async function deliver(site: WidgetSite, booking: Booking, now: Date): Promise<void> {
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
          eq(bookings.visitorEmailStatus, "sent"),
          gt(bookings.createdAt, new Date(now.getTime() - VISITOR_EMAIL_WINDOW_MS)),
        ),
      )
      .limit(1);
    if (recent) return "skipped";
    await sendEmail({ to: booking.email, ...visitorEmail(site, booking), fromName: site.name });
    return "sent";
  } catch (err) {
    console.error("booking visitor email failed", { siteId: site.id, bookingId: booking.id }, err);
    return "failed";
  }
}
