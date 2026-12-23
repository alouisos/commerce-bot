# Booking Mode Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A site can switch its widget to a form-only appointment-request mode: name, email, phone, optional best time to call; saved, emailed to the clinic, confirmed to the visitor; no AI.

**Architecture:** A `purpose` column on `sites` (`assistant` | `booking`) plus clinic contact columns and a `bookings` table. `src/lib/bookings/` owns validation, saving, rate limits and both emails. The widget config carries a `booking` block; the Preact widget renders a `BookingForm` instead of the chat when it is present. AI widget endpoints refuse booking sites. The dashboard gets a Bookings settings card, a Bookings page, and a nav that hides shop-only sections.

**Tech Stack:** Next.js 16 (read `node_modules/next/dist/docs/` before route/server-action code; run `npx next typegen` after adding routes), React 19, Drizzle + Postgres, Preact widget (`widget/`), vitest (+ `CONCIERGE_TEST_DATABASE_URL`), Resend via `src/lib/email/provider.ts`.

**Spec:** docs/superpowers/specs/2026-12-23-booking-mode-design.md (read it, including "Calls made after review").

## Global Constraints

- Site purpose values: exactly `"assistant"` (default) and `"booking"`.
- Booking fields: `name` required, 1–100 chars; `email` required, lowercased, valid, ≤320; `phone` required, ≤40 chars, only digits, spaces and `+ - ( ) .`, at least 8 digits; `bestTime` optional, ≤200 chars. Strip newlines/control characters from every field; phone stored as typed after trimming.
- Booking mode cannot be turned on unless `clinicPhone` is non-empty. Error copy: `Add the clinic's phone number before turning on booking mode.`
- Rate limits on the booking endpoint (via `hit()` in `src/lib/usage/rate-limit.ts`): `booking:<siteId>:<sid>` 5/hour, `booking:ip:<ip>` 30/hour, `booking:site:<siteId>` 50/hour; over any → `WidgetError(429, "Too many requests")`.
- Visitor confirmation email: skipped (status `skipped`) when this site already has a booking from the same lowercased email in the last 24 hours with `visitor_email_status = 'sent'`.
- Status enums: `visitor_email_status` ∈ `pending | sent | skipped | failed`; `clinic_email_status` ∈ `pending | sent | failed`.
- Emails go through `sendEmail` (platform sender), never the marketing path. Visitor email: from display name = clinic name, `Reply-To` = bookings email if set. Clinic email: `Reply-To` = visitor email; subject `New appointment request: <name cut to 60>` (Greek: `Νέο αίτημα ραντεβού: <name>`); clinic email goes to `bookingsEmail`, else all account owners (`ownerEmails`).
- Languages: `en`, `el`. Visitor email in the booking's language; clinic email in the site's default language (`el` if `defaultLanguage === "el"`, else `en`).
- No model call anywhere in booking mode. In booking mode, `chat`, `prompt`, `subscribe` and `lead` widget endpoints respond `WidgetError(409, "This site takes appointment requests only")`.
- Neither email may call the request a confirmed appointment.
- Retention: bookings deleted on the leads schedule (`sites`' account `retention_months`), counted as `bookings` in `applyRetention`'s result.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Two quick submits from the same visitor (double click): one booking, not two — the widget disables the button while sending; the server has the per-session limit.
2. A Greek visitor on a site whose default is English: form strings and visitor email in Greek, clinic email in English.
3. Email provider down: booking still saved and the visitor still sees success; statuses become `failed`.
4. Owner switches a booking site back to assistant: settings, greetings and knowledge are untouched and the chat works again.
5. Name containing `\r\n` or a very long name: no header injection, subject truncated.

---

### Task 1: Data, library and emails

**Files:**
- Modify: `src/db/schema.ts` (sites columns, `bookings` table, `Booking` type); generate `drizzle/0033_booking_mode.sql` with `npm run db:generate` and check it.
- Modify: `src/shared/widget-protocol.ts` (types below).
- Create: `src/lib/bookings/input.ts`, `src/lib/bookings/create.ts`, `src/lib/bookings/emails.ts`, `src/lib/bookings/list.ts`
- Modify: `src/lib/email.ts` (optional `fromName`), `src/lib/privacy/retention.ts`
- Test: `tests/unit/booking-input.test.ts`, `tests/integration/bookings.test.ts`, extend `tests/integration/retention*.test.ts`

**Interfaces (produces):**
- `sites`: `purpose text enum('assistant','booking') not null default 'assistant'`, `bookingsEmail text null`, `clinicPhone text not null default ''`, `clinicAddress text not null default ''`, `clinicWebsite text null`, `privacyUrl text null`.
- `bookings`: `id, siteId (cascade), name, email, phone, bestTime text not null default '', language, clinicEmailStatus, visitorEmailStatus, createdAt`; index on `(site_id, created_at)` and `(site_id, email)`.
- `widget-protocol.ts`:
  ```ts
  export type BookingStrings = { intro: string; name: string; email: string; phone: string; bestTime: string; optional: string; review: string; check: string; edit: string; send: string; sending: string; done: string; doneCall: string; notice: string; privacy: string; error: string; invalidPhone: string };
  export type BookingConfig = { strings: BookingStrings; clinicName: string; clinicPhone: string; privacyUrl: string | null };
  export type BookingRequest = { key: string; sid: string; name: string; email: string; phone: string; bestTime: string; language: string; test?: string };
  ```
  and `WidgetConfig.booking: BookingConfig | null` (add the field; Task 2 fills it).
- `bookingInputSchema` (zod) and `type BookingInput` in `input.ts`, applying the Global Constraints rules.
- `createBooking(site: WidgetSite, body: unknown, ip: string, opts?: { now?: Date }): Promise<{ id: string }>` — validates (zod error → `WidgetError(400, ...)` as the lead path does), rate-limits, inserts, then (not awaited by the caller's response; return a `sent: Promise<void>` on the result for tests: `{ id, sent }`) sends the clinic email then the visitor email, updating statuses. Throws `WidgetError(409, ...)` if `site.purpose !== "booking"`.
- `bookingEmails(...)` in `emails.ts`: pure builders `clinicEmail(site, booking, link)` and `visitorEmail(site, booking)` returning `{ subject, text, headers }`, en/el copy. Visitor email text: received, "our team will call you soon", clinic name, phone, address (if set), website (`clinicWebsite ?? site.baseUrl`), and a line that this is a request, not a confirmed appointment.
- `listBookings(siteId, limit = 200): Promise<Booking[]>` newest first.
- `sendEmail({ ..., fromName? })`: when set, `from` becomes `"<fromName without quotes/newlines>" <address of EMAIL_FROM>`.

- [ ] **Step 1: Failing unit tests** `booking-input.test.ts`: accepts a valid Greek input (`Μαρία`, `maria@x.gr`, `+30 694 123 4567`); rejects phone `12345` (too few digits) and `call me`; strips `\r\n` from name; lowercases email; bestTime defaults to `""`; name of 101 chars rejected.
- [ ] **Step 2: Failing integration tests** `bookings.test.ts` (use `setProviderForTests` to capture mail):
  - saves a booking and sends one clinic email to `bookingsEmail` with `Reply-To` visitor email and a visitor email with the clinic name as display name; both statuses `sent`.
  - no `bookingsEmail` → clinic email to every owner.
  - visitor email language follows the booking (`el` subject/body in Greek), clinic email follows site default.
  - second booking from same email within 24h → `visitorEmailStatus = 'skipped'`, clinic still emailed.
  - provider throws → booking saved, statuses `failed`, `createBooking` resolves.
  - assistant-purpose site → 409.
  - 6th booking in an hour from one `sid` → 429.
  - subject with a 120-char name is cut to 60 chars and has no newline.
- [ ] **Step 3: Retention test**: an old booking is deleted with the leads cutoff, a recent one stays; result has `bookings: 1`.
- [ ] **Step 4:** Run; confirm failures. Implement. `npm run db:generate`, inspect SQL, `npm run db:migrate` on the dev DB.
- [ ] **Step 5:** `npx vitest run tests/unit/booking-input.test.ts tests/integration/bookings.test.ts tests/integration/retention*` pass; `npx tsc --noEmit` clean (fix any `WidgetConfig` construction sites by adding `booking: null` where needed).
- [ ] **Step 6:** Commit.

### Task 2: Widget server — config, booking endpoint, refusals, copy

**Consumes:** Task 1 types and `createBooking`.

**Files:**
- Modify: `src/lib/copy/defaults.ts` (add `BOOKING_COPY: Record<"en"|"el", BookingStrings>` and `bookingCopyFor(language)`)
- Modify: `src/lib/widget/config.ts` (`booking` block; in booking mode `proactivity: "off"`, `emailCapture: false`, `pausedKinds: []`; `greeting.message` = the site's greeting for that language if set, else `strings.intro`)
- Create: `src/app/api/widget/booking/route.ts` (mirrors `lead/route.ts`, responds `201 { ok: true }`; the email promise is not awaited)
- Modify: the `chat`, `prompt`, `subscribe`, `lead` route handlers (or a shared guard helper `assertAssistant(site)` in `src/lib/widget/guard.ts`) to refuse booking sites with 409.
- Test: `tests/integration/widget-booking.test.ts`

- [ ] **Step 1: Failing tests:** config for a booking site has `booking.clinicPhone`, Greek strings for `lang=el`, `proactivity: "off"`, `emailCapture: false`; config for an assistant site has `booking: null`; POST booking route on a booking site → 201 and a row; chat/prompt/subscribe/lead on a booking site → 409; booking route on an assistant site → 409.
- [ ] **Step 2:** Implement; Greek copy must read naturally (e.g. intro `Αφήστε τα στοιχεία σας και η ομάδα μας θα σας καλέσει για να κλείσετε ραντεβού.`, done `Το αίτημά σας στάλθηκε. Θα σας καλέσουμε σύντομα.`). Notice line: `We use these details only to arrange your appointment.` / `Χρησιμοποιούμε αυτά τα στοιχεία μόνο για να κανονίσουμε το ραντεβού σας.`
- [ ] **Step 3:** Tests pass; `npx next typegen && npx tsc --noEmit` clean. Commit.

### Task 3: Widget UI — BookingForm

**Consumes:** `BookingConfig`, `BookingRequest` from Task 1. Endpoint `POST /api/widget/booking?key=` (Task 2).

**Files:**
- Create: `widget/src/ui/BookingForm.tsx`; modify `widget/src/api.ts` (`sendBooking(apiBase, req): Promise<void>`, throws on non-2xx), `widget/src/ui/App.tsx` (when `config.booking`, the open panel shows intro + `BookingForm` instead of messages/composer; no prompts; launcher, corner, badge, close as today), `widget/src/styles.css`.
- Test: `widget/test/booking.test.tsx`

Form steps: `form` → (submit, browser validation + phone rule) → `review` (summary list; buttons Edit / Send) → `sending` (Send disabled) → `done` (done text + "call us" line with `clinicPhone` as a `tel:` link). Server error → back to `review` with `strings.error` in a `role="alert"`. Fields use labelled inputs with `autocomplete` `name`, `email`, `tel`; best time marked optional. Notice line and privacy link (when set) under the form.

- [ ] **Step 1: Failing tests:** booking config renders the form, not the composer; invalid phone shows `invalidPhone` and doesn't reach review; review shows the typed values and Edit returns with them kept; Send posts exactly the typed phone and the config language, and shows done with a `tel:` link; failed send shows the error and keeps the values; double-click Send posts once.
- [ ] **Step 2:** Implement; `npx vitest run widget/test` passes; `npm run widget:build` succeeds. Commit.

### Task 4: Dashboard — settings, Bookings page, nav

**Consumes:** Task 1 columns, `listBookings`.

**Files:**
- Modify: `src/lib/site-settings.ts` (`bookingSettingsSchema` + `updateBookingSettings(siteId, input)`: purpose, bookingsEmail (empty → null, valid email), clinicPhone, clinicAddress, clinicWebsite (http/https URL or empty→null), privacyUrl (same); refuse `purpose: "booking"` with empty phone using the Global Constraints copy).
- Create: `src/app/app/sites/[siteId]/settings/booking-form.tsx` + server action in `settings/actions.ts`; show the card on the Settings page (top, so the mode is the first thing seen).
- Create: `src/app/app/sites/[siteId]/bookings/page.tsx` (table: when, name, phone as `tel:` link, email, best time, clinic email status; empty state `No appointment requests yet.`).
- Modify: `src/components/sign-stack-items.ts` — `signItems(area, path, isOwner, purpose = "assistant")`: booking sites show Overview, Bookings, Conversations, Leads, Settings, Install; assistant sites unchanged (no Bookings). Thread `purpose` from the site layout to `SignStack`.
- Modify: shop-only pages (`ask`, `audit`, `knowledge`, `emails`, `buyers`) redirect to `/app/sites/<id>/bookings` for booking sites; Settings hides the shop-only cards for booking sites.
- Test: `tests/integration/booking-settings.test.ts`, `tests/unit/sign-stack-items.test.ts` (extend existing if present).

- [ ] **Step 1: Failing tests:** settings save round-trip; booking with empty phone refused with the exact copy; invalid bookings email refused; switching back to assistant leaves `guardrails`/`personality` unchanged; nav items for booking vs assistant purpose.
- [ ] **Step 2:** Implement (impeccable-level polish not required; follow the existing settings card and table styles).
- [ ] **Step 3:** Tests pass; `npx next typegen && npx tsc --noEmit && npx eslint src` clean; full `npx vitest run` green. Commit.
