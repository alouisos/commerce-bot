# Booking mode — design

**Status:** draft for the owner's approval, 2026-12-23.

## Intent

Concierge today is a shop assistant. Some prospective customers are clinics: they don't want a chatbot, they want visitors to leave an appointment request that the front desk calls back. Booking mode turns a site's widget into exactly that: a booking-request form, with no AI.

Why: a clinic needs a phone number that works. A form the visitor fills in gets the number exactly as typed, costs nothing per request, and can't say anything medically wrong.

## Goals

- A site can be switched to **booking mode** in Settings.
- In booking mode the widget opens straight to a booking form: **name, email, phone** (required) and **best time to call** (optional, free text).
- Each submitted request is saved, shown in the dashboard, and emailed to the clinic immediately.
- The visitor gets a confirmation email: the request was received, clinic staff will call soon, and the clinic's contact details.
- Greek and English, like the rest of the widget.

## Non-goals

- No real time slots, calendars or availability. The clinic calls back and agrees a time.
- No AI in booking mode: no chat, no model calls, no answers to questions.
- No reason for the visit, symptoms or any free-text health information. Keeping to contact details keeps the request out of GDPR's special-category (health) data.
- No reminders, cancellations, or follow-up email sequences.

## Anti-goals

- Anything that reads as a confirmed appointment. Both emails say it is a **request** and that the clinic will call.
- A phone number or email altered between what the visitor typed and what the clinic receives.
- Visitor emails that look like spam or can be abused to send mail to strangers.

## Approaches considered

1. **Booking card inside the chat**: the bot steers every reply towards a form. Rejected once the owner chose "booking only": the bot added nothing but cost.
2. **Bot collects details in conversation**: natural, but the model could miscopy a phone number, and it needs a new tool-calling path. Rejected.
3. **Form only, no bot (chosen by the owner).** Simplest, exact data, no model cost, same behaviour in both languages.

## The design

### Settings (site)

- `mode`: `"assistant"` (today's behaviour, default) or `"booking"`.
- In booking mode, a **Bookings** section in Settings:
  - **Bookings email**: where requests go. Empty means the account owners (as leads do today).
  - **Clinic contact details** shown in the visitor's email: clinic name (defaults to the site name), phone, address (optional), and an optional website link (defaults to the site's base URL).
  - **Intro line** above the form, per language (defaults supplied, e.g. "Leave your details and our team will call you to arrange your appointment.").
  - **Privacy policy link** (optional) shown under the form.
- Switching to booking mode hides the shop-only settings and pages (products, personality, proactivity, buyer emails, audit) for that site; switching back restores them unchanged. Nothing is deleted.

### Widget

- Config tells the widget the site is in booking mode, with the form strings and intro line in the visitor's language.
- Launcher and corner as today. Opening it shows the intro line and the form, not a chat. No proactive prompts in booking mode.
- Fields: name (required, up to 100), email (required, validated), phone (required; digits, spaces, `+`, `-`, `(`, `)`; at least 8 digits), best time to call (optional, up to 200).
- Before sending, the visitor sees a short "Check your details" summary and confirms; then "Request sent. We'll call you soon." with the clinic's phone.
- Under the form: one line that the details are used only to arrange the appointment, with the privacy link when set.

### Server

- New widget endpoint `booking`, following `lead`: validates, rate-limits (per session, per IP, per site, as leads do), saves, then sends both emails without making the visitor wait. An email failure never fails the request.
- Storage: a `bookings` table (site, name, email, phone, best time, language, created at, clinic-email status, visitor-email status). Kept separate from `leads` because the fields and the emails differ.
- Retention: bookings are deleted on the same schedule as leads.

### Emails

- **To the clinic** (bookings email or owners): subject "New appointment request: <name>", body with name, phone (first), email, best time, the time of the request, and a link to the dashboard list. Reply-To is the visitor's email. Sent in the site's default language.
- **To the visitor**: in the language they used. Says the request was received, the clinic's staff will call soon, and gives the clinic's name, phone, address and website. Sent from the platform's sending address with the clinic's name as the sender name; Reply-To is the bookings email when set. One email per request, no tracking links, no marketing.
- Abuse limits: the visitor email goes out at most once per address per site per day; further requests from that address are saved and sent to the clinic but don't re-email the visitor. Bounces and complaints count towards the site's existing email reputation checks.

### Dashboard

- A **Bookings** page (in the site's nav when in booking mode): newest first, name, phone, email, best time, when, and whether the clinic email went out.

### Usage and plans

- Bookings use no model, so they count against no model quota. They are rate-limited as above.

## Calls made after review (Claude's, for the owner to check)

1. **Sending path.** Both booking emails are transactional, so they go through the platform's notification sender (`sendEmail`, `EMAIL_FROM`) with the clinic's name as the display name and Reply-To set as above. They do not go through the shop's marketing path: no consent, unsubscribe footer or suppression gates. Bounces and complaints are recorded on the booking (visitor-email status) but don't pause the site.
2. **Visitor email limit.** Checked against the `bookings` table (an earlier request from the same lowercased email on this site in the last 24 hours whose visitor email was sent). Visitor-email status values: `pending`, `sent`, `skipped` (limit), `failed`. The clinic email has `pending`, `sent`, `failed`.
3. **Language.** The widget sends the visitor's language (`en` or `el`, the same one it already uses for its strings) in the booking body; anything else is stored as the site's default.
4. **Settings storage.** New columns on `sites` (`mode`, `bookings_email`, `clinic_phone`, `clinic_address`, `clinic_website`, `privacy_url`) plus booking intro lines per language in the existing per-language copy mechanism. Booking mode can't be turned on until a clinic phone is set; the bookings email is optional.
5. **Server-side enforcement.** In booking mode the `chat`, `prompt`, `subscribe` and `lead` widget endpoints refuse requests, so no model cost is possible even from a stale widget. The Leads and Conversations pages stay reachable for history; Audit, Products/knowledge tools and buyer emails are hidden.
6. **Retention and erasure.** A new delete for `bookings` in `applyRetention`, on the leads schedule, counted in its result. Any per-person export/erasure that covers leads covers bookings too.
7. **Input safety.** Newlines and control characters are stripped from all fields; the subject uses the name cut to 60 characters. Phone is stored as typed, trimmed.
8. **Consent.** A notice line, no checkbox: the visitor is asking to be contacted, which is the legal basis. The privacy link shows when set.

## Left to the builder

- Exact copy for both languages (to be checked by the owner).
- Exact layout of the form within the existing widget styles.
- Whether `mode` gates the shop features by hiding nav items or by redirecting their pages.
