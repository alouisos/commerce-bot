import { desc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { bookings, type Booking } from "@/db/schema";

export const BOOKINGS_PAGE_LIMIT = 200;

/** The site's appointment requests, newest first. Callers must have checked access to the site. */
export function listBookings(siteId: string, limit = BOOKINGS_PAGE_LIMIT): Promise<Booking[]> {
  return db
    .select()
    .from(bookings)
    .where(eq(bookings.siteId, siteId))
    .orderBy(desc(bookings.createdAt), desc(bookings.id))
    .limit(limit);
}
