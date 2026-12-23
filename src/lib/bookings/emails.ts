// The two emails a booking request sends: to the clinic, and a confirmation of receipt to the visitor.
// Pure builders; src/lib/bookings/create.ts sends them. Neither email may call the request a confirmed appointment.
import type { Booking, Site } from "@/db/schema";
import { stripControl } from "@/lib/bookings/input";

export type BookingLanguage = "en" | "el";

export type BookingEmail = { subject: string; text: string; headers: Record<string, string> };

export type BookingEmailSite = Pick<
  Site,
  "name" | "baseUrl" | "defaultLanguage" | "bookingsEmail" | "clinicPhone" | "clinicAddress" | "clinicWebsite"
>;

export type BookingEmailBooking = Pick<Booking, "name" | "email" | "phone" | "bestTime" | "language" | "createdAt">;

/** "en" or "el"; anything else is `fallback`. */
export function bookingLanguage(language: string | null | undefined, fallback: BookingLanguage = "en"): BookingLanguage {
  const l = language?.trim().toLowerCase().split(/[-_]/)[0];
  return l === "el" || l === "en" ? l : fallback;
}

/** The language the clinic reads its emails in: the site's default. */
export function siteBookingLanguage(site: Pick<Site, "defaultLanguage">): BookingLanguage {
  return bookingLanguage(site.defaultLanguage, "en");
}

const SUBJECT_NAME_MAX = 60;

function subjectName(name: string): string {
  return [...stripControl(name)].slice(0, SUBJECT_NAME_MAX).join("").trim();
}

function when(d: Date): string {
  return `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

const CLINIC = {
  en: {
    subject: (name: string) => `New appointment request: ${name}`,
    intro: (site: string) =>
      `New appointment request from ${site}. Please call the visitor to arrange a time: nothing has been booked yet.`,
    name: "Name",
    phone: "Phone",
    email: "Email",
    bestTime: "Best time to call",
    notGiven: "not given",
    received: "Received",
    reply: "Reply to this email to write to the visitor.",
    all: "All appointment requests",
  },
  el: {
    subject: (name: string) => `Νέο αίτημα ραντεβού: ${name}`,
    intro: (site: string) =>
      `Νέο αίτημα ραντεβού από το ${site}. Καλέστε τον επισκέπτη για να κανονίσετε την ώρα: δεν έχει κλειστεί ακόμη ραντεβού.`,
    name: "Όνομα",
    phone: "Τηλέφωνο",
    email: "Email",
    bestTime: "Καλύτερη ώρα για κλήση",
    notGiven: "δεν δόθηκε",
    received: "Ελήφθη",
    reply: "Απαντήστε σε αυτό το email για να γράψετε στον επισκέπτη.",
    all: "Όλα τα αιτήματα ραντεβού",
  },
} as const;

const VISITOR = {
  en: {
    subject: (clinic: string) => `We've received your appointment request - ${clinic}`,
    hello: (name: string) => `Hello ${name},`,
    received: "We've received your appointment request. Our team will call you soon to arrange a time.",
    notConfirmed: "This is a request, not a confirmed appointment: your appointment is arranged when we call you.",
    contact: "Our contact details:",
    phone: "Phone",
    address: "Address",
    website: "Website",
    why: (clinic: string) => `You're receiving this email because you asked ${clinic} to call you about an appointment.`,
  },
  el: {
    subject: (clinic: string) => `Λάβαμε το αίτημα ραντεβού σας - ${clinic}`,
    hello: (name: string) => `Γεια σας ${name},`,
    received: "Λάβαμε το αίτημά σας για ραντεβού. Η ομάδα μας θα σας καλέσει σύντομα για να κανονίσουμε την ώρα.",
    notConfirmed:
      "Πρόκειται για αίτημα και δεν είναι επιβεβαιωμένο ραντεβού: το ραντεβού κλείνει όταν σας καλέσουμε.",
    contact: "Τα στοιχεία επικοινωνίας μας:",
    phone: "Τηλέφωνο",
    address: "Διεύθυνση",
    website: "Ιστότοπος",
    why: (clinic: string) =>
      `Λαμβάνετε αυτό το email επειδή ζητήσατε από το ${clinic} να σας καλέσει για ραντεβού.`,
  },
} as const;

/** To the clinic (bookings email or owners), in the site's default language. Reply-To is the visitor. */
export function clinicEmail(site: BookingEmailSite, booking: BookingEmailBooking, link: string): BookingEmail {
  const c = CLINIC[siteBookingLanguage(site)];
  const clinicName = stripControl(site.name);
  const text = [
    c.intro(clinicName),
    "",
    `${c.name}: ${booking.name}`,
    `${c.phone}: ${booking.phone}`,
    `${c.email}: ${booking.email}`,
    `${c.bestTime}: ${booking.bestTime || c.notGiven}`,
    `${c.received}: ${when(booking.createdAt)}`,
    "",
    c.reply,
    "",
    `${c.all}: ${link}`,
  ].join("\n");
  return { subject: c.subject(subjectName(booking.name)), text, headers: { "Reply-To": booking.email } };
}

/** To the visitor, in the booking's language: received, we'll call you, and the clinic's contact details. */
export function visitorEmail(site: BookingEmailSite, booking: BookingEmailBooking): BookingEmail {
  const v = VISITOR[bookingLanguage(booking.language, siteBookingLanguage(site))];
  const clinicName = stripControl(site.name);
  const address = site.clinicAddress.trim();
  const text = [
    v.hello(booking.name),
    "",
    v.received,
    "",
    v.notConfirmed,
    "",
    v.contact,
    clinicName,
    `${v.phone}: ${site.clinicPhone}`,
    ...(address ? [`${v.address}: ${address}`] : []),
    `${v.website}: ${site.clinicWebsite || site.baseUrl}`,
    "",
    v.why(clinicName),
  ].join("\n");
  const headers: Record<string, string> = site.bookingsEmail ? { "Reply-To": site.bookingsEmail } : {};
  return { subject: v.subject(clinicName), text, headers };
}
