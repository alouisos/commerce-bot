/** @jsxImportSource preact */
import { useEffect, useRef, useState } from "preact/hooks";
import type { BookingConfig } from "../../../src/shared/widget-protocol";

export type BookingValues = { name: string; email: string; phone: string; bestTime: string };

/** Mirrors the server: at most 40 characters, only digits, spaces and + - ( ) ., at least 8 digits. */
export function validPhone(phone: string): boolean {
  const p = phone.trim();
  return p.length <= 40 && /^[\d\s+\-().]+$/.test(p) && (p.match(/\d/g)?.length ?? 0) >= 8;
}

type Step = "form" | "review" | "sending" | "done";

export function BookingForm({
  booking,
  intro,
  onSubmit,
}: {
  booking: BookingConfig;
  /** The site's greeting for the visitor's language; the form's own intro when empty. */
  intro?: string;
  onSubmit: (v: BookingValues) => Promise<void>;
}) {
  const { strings: s } = booking;
  const [step, setStep] = useState<Step>("form");
  const [v, setV] = useState<BookingValues>({ name: "", email: "", phone: "", bestTime: "" });
  const [phoneError, setPhoneError] = useState(false);
  const [failed, setFailed] = useState(false);
  const sendingRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === "review") headingRef.current?.focus();
    if (step === "done") doneRef.current?.focus();
  }, [step]);

  const set = (k: keyof BookingValues) => (e: Event) => {
    const value = (e.currentTarget as HTMLInputElement).value;
    setV((cur) => ({ ...cur, [k]: value }));
    if (k === "phone") setPhoneError(false);
    if (k === "name") nameRef.current?.setCustomValidity("");
  };

  function review(e: Event) {
    e.preventDefault();
    const form = formRef.current;
    // A name of only spaces counts as empty.
    nameRef.current?.setCustomValidity(v.name.trim() ? "" : s.name);
    // Browser validation first (required, email); it focuses the first invalid field itself.
    if (form && !form.checkValidity()) {
      form.reportValidity();
      return;
    }
    if (!validPhone(v.phone)) {
      setPhoneError(true);
      phoneRef.current?.focus();
      return;
    }
    setFailed(false);
    setStep("review");
  }

  async function send() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setStep("sending");
    try {
      await onSubmit({
        name: v.name.trim(),
        email: v.email.trim(),
        phone: v.phone.trim(),
        bestTime: v.bestTime.trim(),
      });
      setStep("done");
    } catch {
      setFailed(true);
      setStep("review");
    } finally {
      sendingRef.current = false;
    }
  }

  if (step === "done") {
    const tel = booking.clinicPhone.replace(/[^\d+]/g, "");
    return (
      <div class="booking" ref={doneRef} tabIndex={-1}>
        <p class="booking-done">{s.done}</p>
        <p class="booking-call">
          {s.doneCall} <a href={`tel:${tel}`}>{booking.clinicPhone}</a>
        </p>
      </div>
    );
  }

  if (step === "review" || step === "sending") {
    const rows: [string, string][] = [
      [s.name, v.name.trim()],
      [s.email, v.email.trim()],
      [s.phone, v.phone.trim()],
      ...(v.bestTime.trim() ? ([[s.bestTime, v.bestTime.trim()]] as [string, string][]) : []),
    ];
    return (
      <div class="booking">
        <h3 class="booking-heading" tabIndex={-1} ref={headingRef}>
          {s.review}
        </h3>
        <dl class="booking-summary">
          {rows.map(([k, val]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{val}</dd>
            </div>
          ))}
        </dl>
        {failed && (
          <p class="booking-error" role="alert">
            {s.error}
          </p>
        )}
        <div class="booking-actions">
          <button type="button" class="booking-edit" disabled={step === "sending"} onClick={() => setStep("form")}>
            {s.edit}
          </button>
          <button type="button" class="send" disabled={step === "sending"} onClick={() => void send()}>
            {step === "sending" ? s.sending : s.send}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form class="booking" ref={formRef} onSubmit={review}>
      <p class="booking-intro">{intro?.trim() ? intro : s.intro}</p>
      <label>
        {s.name}
        <input ref={nameRef} type="text" name="name" autoComplete="name" required maxLength={100} value={v.name} onInput={set("name")} />
      </label>
      <label>
        {s.email}
        <input type="email" name="email" autoComplete="email" required maxLength={320} value={v.email} onInput={set("email")} />
      </label>
      <label>
        {s.phone}
        <input
          ref={phoneRef}
          type="tel"
          name="phone"
          autoComplete="tel"
          required
          maxLength={40}
          value={v.phone}
          onInput={set("phone")}
          aria-invalid={phoneError ? "true" : undefined}
          aria-describedby={phoneError ? "cc-phone-error" : undefined}
        />
      </label>
      {phoneError && (
        <p class="booking-error" id="cc-phone-error" role="alert">
          {s.invalidPhone}
        </p>
      )}
      <label>
        {s.bestTime} <span class="booking-optional">({s.optional})</span>
        <input type="text" name="bestTime" maxLength={200} value={v.bestTime} onInput={set("bestTime")} />
      </label>
      <button type="submit" class="send">
        {s.check}
      </button>
      <p class="booking-notice">
        {s.notice}
        {booking.privacyUrl && (
          <>
            {" "}
            <a href={booking.privacyUrl} target="_blank" rel="noopener noreferrer">
              {s.privacy}
            </a>
          </>
        )}
      </p>
    </form>
  );
}
