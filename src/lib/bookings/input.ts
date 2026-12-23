import { z } from "zod";
import { sidSchema } from "@/lib/widget/guard";

/** Line breaks and other control characters become one space: nothing a visitor types reaches a header as-is. */
export function stripControl(s: string): string {
  return s.replace(/[\p{Cc}\u2028\u2029]+/gu, " ").trim();
}

const clean = () => z.string().transform(stripControl);

const PHONE_CHARS = /^[0-9 +\-().]+$/;
const MIN_PHONE_DIGITS = 8;

/** The booking form's fields (see the Global Constraints in the booking-mode plan). */
export const bookingInputSchema = z.object({
  sid: sidSchema,
  name: clean().pipe(z.string().min(1).max(100)),
  email: clean().pipe(z.string().toLowerCase().max(320).pipe(z.email())),
  // Stored as typed (trimmed): the clinic calls exactly the number the visitor gave.
  phone: clean().pipe(
    z
      .string()
      .max(40)
      .regex(PHONE_CHARS)
      .refine((p) => (p.match(/\d/g)?.length ?? 0) >= MIN_PHONE_DIGITS, { message: "Too few digits" }),
  ),
  bestTime: clean().pipe(z.string().max(200)).default(""),
  /** The widget's language; createBooking keeps "en" or "el" and stores anything else as the site's default. */
  language: z.string().max(35).nullish(),
});

export type BookingInput = z.infer<typeof bookingInputSchema>;
