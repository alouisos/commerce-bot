import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db/client";
import { accounts, siteGreetings, sites, type Account, type Site } from "@/db/schema";
import { MODEL_CHOICES } from "@/lib/ai/models";
import { PERSONALITIES, PERSONALITY_NOTES_MAX } from "@/lib/chat/personality";
import { ANSWER_STYLES } from "@/lib/chat/style";
import { ValidationError } from "@/lib/errors";
import { imageSize, sniffImageType } from "@/lib/files";
import { isAccountMemberEmail } from "@/lib/leads";
import { planStatus } from "@/lib/plans";
import { clearPromptCache } from "@/lib/prompts/cache";
import { emailLogoKey, getStorage, greetingImageKey } from "@/lib/storage";

const lang = z.string().regex(/^[a-z]{2}$/, "Use a two-letter language code such as en");

const origin = z
  .string()
  .trim()
  .refine((v) => {
    try {
      const u = new URL(v);
      return (u.protocol === "http:" || u.protocol === "https:") && u.origin === v;
    } catch {
      return false;
    }
  }, "Enter an origin like https://example.com (no path)");

export const siteSettingsSchema = z.object({
  botName: z.string().trim().min(1, "Bot name is required").max(40, "Bot name is at most 40 characters"),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1f2937"),
  corner: z.enum(["bottom-right", "bottom-left"]),
  defaultLanguage: lang,
  guardrails: z.string().max(2000, "Guardrails are at most 2,000 characters"),
  personality: z.enum(PERSONALITIES, { error: "Choose a personality for the bot" }),
  personalityNotes: z
    .string()
    .trim()
    .max(PERSONALITY_NOTES_MAX, `The personality description is at most ${PERSONALITY_NOTES_MAX} characters`),
  greetings: z
    .array(z.object({ language: lang, message: z.string().trim().min(1, "Greeting is required").max(280, "Greeting is at most 280 characters") }))
    .max(10)
    .refine((g) => new Set(g.map((x) => x.language)).size === g.length, "Each language can only appear once"),
  allowedOrigins: z.array(origin).max(10, "At most 10 allowed origins"),
  proactivity: z.enum(["off", "gentle", "active", "eager"], { error: "Choose how proactive the bot should be" }),
  /** Answer sources (src/lib/chat/sources.ts); left as it is when not sent. */
  sourceWeight: z.preprocess(
    (v) => (v === undefined || v === "" ? undefined : Number(v)),
    z
      .number({ error: "Choose where answers come from" })
      .int("Choose where answers come from")
      .min(-2, "Choose where answers come from")
      .max(2, "Choose where answers come from")
      .optional(),
  ),
  /** Answer style (src/lib/chat/style.ts); left as it is when not sent. */
  answerStyle: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(ANSWER_STYLES, { error: "Choose an answer style" }).optional(),
  ),
  /** The models for chat replies and for suggestions (src/lib/ai/models.ts); left as they are when not sent. */
  chatModel: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(MODEL_CHOICES, { error: "Choose a model for chat replies" }).optional(),
  ),
  suggestionModel: z.preprocess(
    (v) => (v === "" ? undefined : v),
    z.enum(MODEL_CHOICES, { error: "Choose a model for suggestions" }).optional(),
  ),
});

export type SiteSettingsInput = z.infer<typeof siteSettingsSchema>;

export async function updateSiteSettings(siteId: string, input: unknown): Promise<void> {
  const parsed = siteSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  }
  const s = parsed.data;
  await db.transaction(async (tx) => {
    await tx
      .update(sites)
      .set({
        botName: s.botName,
        accentColor: s.accentColor,
        corner: s.corner,
        defaultLanguage: s.defaultLanguage,
        guardrails: s.guardrails,
        personality: s.personality,
        personalityNotes: s.personalityNotes,
        allowedOrigins: [...new Set(s.allowedOrigins)],
        proactivity: s.proactivity,
        ...(s.sourceWeight !== undefined ? { sourceWeight: s.sourceWeight } : {}),
        ...(s.answerStyle !== undefined ? { answerStyle: s.answerStyle } : {}),
        ...(s.chatModel !== undefined ? { chatModel: s.chatModel } : {}),
        ...(s.suggestionModel !== undefined ? { suggestionModel: s.suggestionModel } : {}),
      })
      .where(eq(sites.id, siteId));
    await tx.delete(siteGreetings).where(eq(siteGreetings.siteId, siteId));
    if (s.greetings.length > 0) {
      await tx.insert(siteGreetings).values(s.greetings.map((g) => ({ siteId, ...g })));
    }
  });
  // Guardrails, the personality, the answer sources, the answer style or the suggestion model may have changed
  // (suggestions are written from the same knowledge and labelled context); suggestions written under the old
  // ones are dropped.
  await clearPromptCache(siteId);
}

const optionalUrl = z
  .string()
  .trim()
  .max(500, "Web addresses are at most 500 characters")
  .refine((v) => {
    if (v === "") return true;
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }, "Enter a web address starting with http:// or https://");

export const bookingSettingsSchema = z.object({
  purpose: z.enum(["assistant", "booking"], { error: "Choose what the widget does" }),
  bookingsEmail: z
    .string()
    .trim()
    .max(320, "The email address is too long")
    .refine((v) => v === "" || z.email().safeParse(v).success, "Enter a valid email address for appointment requests"),
  clinicPhone: z.string().trim().max(40, "The phone number is at most 40 characters"),
  clinicAddress: z.string().trim().max(300, "The address is at most 300 characters"),
  clinicWebsite: optionalUrl,
  privacyUrl: optionalUrl,
});

export type BookingSettingsInput = z.infer<typeof bookingSettingsSchema>;

/** Saves the widget's purpose and the clinic contact details. Never touches the assistant's own settings. */
export async function updateBookingSettings(siteId: string, input: unknown): Promise<void> {
  const parsed = bookingSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  }
  const s = parsed.data;
  if (s.purpose === "booking" && s.clinicPhone === "") {
    throw new ValidationError("Add the clinic's phone number before turning on booking mode.");
  }
  // Only a member of the account may receive requests and be the visitor's Reply-To: the site owner can't
  // point the platform's emails at an arbitrary address.
  if (s.bookingsEmail !== "") {
    const [site] = await db.select({ accountId: sites.accountId }).from(sites).where(eq(sites.id, siteId));
    if (!site || !(await isAccountMemberEmail(site.accountId, s.bookingsEmail))) {
      throw new ValidationError(
        "The bookings email must belong to a member of this account. Invite the person first, then use their email.",
      );
    }
  }
  await db
    .update(sites)
    .set({
      purpose: s.purpose,
      bookingsEmail: s.bookingsEmail === "" ? null : s.bookingsEmail.toLowerCase(),
      clinicPhone: s.clinicPhone,
      clinicAddress: s.clinicAddress,
      clinicWebsite: s.clinicWebsite === "" ? null : s.clinicWebsite,
      privacyUrl: s.privacyUrl === "" ? null : s.privacyUrl,
    })
    .where(eq(sites.id, siteId));
}

/** The settings an answer audit shows and can change: the "levers" of an answer. */
export const LEVER_KEYS = ["guardrails", "personality", "personalityNotes", "answerStyle", "chatModel"] as const;
export type LeverKey = (typeof LEVER_KEYS)[number];
export type LeversInput = Partial<Pick<SiteSettingsInput, LeverKey>>;

/** The lever fields of the Settings schema, each optional: the same rules and messages as Settings. */
export const leversSchema = siteSettingsSchema
  .pick({ guardrails: true, personality: true, personalityNotes: true, answerStyle: true, chatModel: true })
  .partial();

/** Validates lever values; throws a ValidationError with the Settings message. Only the levers given are kept. */
export function parseLevers(input: unknown): LeversInput {
  const parsed = leversSchema.safeParse(input);
  if (!parsed.success) throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  return Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as LeversInput;
}

/** Changes only the given levers, validated as Settings validates them. */
export async function updateLevers(siteId: string, input: LeversInput): Promise<void> {
  const levers = parseLevers(input);
  if (Object.keys(levers).length === 0) return;
  await db.update(sites).set(levers).where(eq(sites.id, siteId));
  // Suggestions written under the old guardrails or personality are dropped, as on a Settings save.
  await clearPromptCache(siteId);
}

export const RETENTION_MONTHS = [6, 12, 24, 36] as const;

export const emailSettingsSchema = z.object({
  emailMode: z.enum(["approval", "automatic"], { error: "Choose how emails are sent" }),
  emailIntervalDays: z.coerce
    .number({ error: "Enter the days between emails" })
    .int("Enter whole days")
    .min(1, "Send at most one email a day")
    .max(30, "Wait at most 30 days between emails"),
  emailMaxPerPerson: z.coerce
    .number({ error: "Enter how many emails per person" })
    .int("Enter a whole number")
    .min(1, "Send at least 1 email per person")
    .max(10, "Send at most 10 emails per person"),
  emailFromName: z.string().trim().max(60, "The from name is at most 60 characters"),
  emailFromLocal: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i, "Use only letters, numbers, dots, dashes or underscores before the @"),
  retentionMonths: z.coerce
    .number()
    .refine((n) => (RETENTION_MONTHS as readonly number[]).includes(n), "Choose 6, 12, 24 or 36 months"),
  consentMode: z.enum(["auto", "required", "off"], { error: "Choose a cookie-consent mode" }),
  emailAsk: z.boolean(),
});

export async function updateEmailSettings(siteId: string, input: unknown): Promise<void> {
  const parsed = emailSettingsSchema.safeParse(input);
  if (!parsed.success) {
    throw new ValidationError(parsed.error.issues.map((i) => i.message).join("; "));
  }
  const s = parsed.data;
  if (s.emailMode === "automatic") {
    const [row] = await db
      .select({ plan: accounts.plan, trialEndsAt: accounts.trialEndsAt, limitOverrides: accounts.limitOverrides })
      .from(sites)
      .innerJoin(accounts, eq(accounts.id, sites.accountId))
      .where(eq(sites.id, siteId));
    if (!row || !planStatus(row, new Date()).limits.autoSendEmails) {
      throw new ValidationError("Automatic sending needs the Growth plan or higher");
    }
  }
  await db
    .update(sites)
    .set({
      emailMode: s.emailMode,
      emailIntervalDays: s.emailIntervalDays,
      emailMaxPerPerson: s.emailMaxPerPerson,
      emailFromName: s.emailFromName === "" ? null : s.emailFromName,
      emailFromLocal: s.emailFromLocal.toLowerCase(),
      retentionMonths: s.retentionMonths,
      consentMode: s.consentMode,
      emailAsk: s.emailAsk,
    })
    .where(eq(sites.id, siteId));
}

/** "automatic" only while the plan allows it; a downgraded site goes back to the approval queue. */
export function effectiveEmailMode(
  site: Pick<Site, "emailMode">,
  account: Pick<Account, "plan" | "trialEndsAt" | "limitOverrides">,
  now: Date = new Date(),
): "approval" | "automatic" {
  return site.emailMode === "automatic" && planStatus(account, now).limits.autoSendEmails ? "automatic" : "approval";
}

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const IMAGE_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;

/** Checks an uploaded image's size and real type against the allowed types. */
async function readImage<T extends keyof typeof IMAGE_EXT>(file: File, allowed: readonly T[], what: string): Promise<{ body: Uint8Array; type: T }> {
  if (file.size > MAX_IMAGE_BYTES) throw new ValidationError("The image must be 2 MB or smaller");
  const body = new Uint8Array(await file.arrayBuffer());
  if (body.length > MAX_IMAGE_BYTES) throw new ValidationError("The image must be 2 MB or smaller");
  const sniffed = sniffImageType(body);
  if (!sniffed || !(allowed as readonly string[]).includes(sniffed)) throw new ValidationError(`The image must be a ${what} file`);
  if (file.type !== sniffed) throw new ValidationError("The file content does not match its type");
  return { body, type: sniffed as T };
}

export async function setGreetingImage(siteId: string, file: File): Promise<void> {
  const { body, type } = await readImage(file, ["image/png", "image/jpeg", "image/webp"], "PNG, JPEG or WEBP");
  const storage = getStorage();
  const key = greetingImageKey(siteId, IMAGE_EXT[type]);
  await storage.put(key, body, type);
  const [prev] = await db.select({ key: sites.greetingImageKey }).from(sites).where(eq(sites.id, siteId));
  await db.update(sites).set({ greetingImageKey: key }).where(eq(sites.id, siteId));
  if (prev?.key) await storage.delete(prev.key);
}

/** The logo for the shop's emails. No WEBP: Outlook and older mail apps don't show it. */
export async function setEmailLogo(siteId: string, file: File): Promise<void> {
  const { body, type } = await readImage(file, ["image/png", "image/jpeg"], "PNG or JPEG");
  const storage = getStorage();
  const size = imageSize(body);
  if (!size) throw new ValidationError("The image couldn't be read. Try saving it again as a PNG");
  const key = emailLogoKey(siteId, IMAGE_EXT[type]);
  await storage.put(key, body, type);
  // The old file stays: emails already delivered point at it and must not show a broken image.
  await db
    .update(sites)
    .set({ emailLogoKey: key, emailLogoWidth: size.width, emailLogoHeight: size.height })
    .where(eq(sites.id, siteId));
}

/** Later emails go without a logo; the file stays for emails already delivered. */
export async function removeEmailLogo(siteId: string): Promise<void> {
  await db.update(sites).set({ emailLogoKey: null, emailLogoWidth: null, emailLogoHeight: null }).where(eq(sites.id, siteId));
}

const POSTAL_MAX = 300;

/** The postal address in the footer of the shop's emails: up to 6 short lines. */
export async function setPostalAddress(siteId: string, value: string): Promise<void> {
  const lines = value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (lines.length > 6) throw new ValidationError("Keep the address to 6 lines or fewer");
  const address = lines.join("\n");
  if (address.length > POSTAL_MAX) throw new ValidationError(`Keep the address under ${POSTAL_MAX} characters`);
  await db.update(sites).set({ postalAddress: address }).where(eq(sites.id, siteId));
}

export async function removeGreetingImage(siteId: string): Promise<void> {
  const [prev] = await db.select({ key: sites.greetingImageKey }).from(sites).where(eq(sites.id, siteId));
  await db.update(sites).set({ greetingImageKey: null }).where(eq(sites.id, siteId));
  if (prev?.key) await getStorage().delete(prev.key);
}
