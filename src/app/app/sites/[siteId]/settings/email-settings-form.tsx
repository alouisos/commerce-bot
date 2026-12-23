"use client";

import { useActionState } from "react";
import { saveEmailSettingsAction, type SettingsState } from "./actions";
import { Choice, FormFooter, SettingsCard, useDirty } from "./parts";

type Initial = {
  emailMode: "approval" | "automatic";
  emailIntervalDays: number;
  emailMaxPerPerson: number;
  emailFromName: string;
  emailFromLocal: string;
  retentionMonths: number;
  consentMode: "auto" | "required" | "off";
  emailAsk: boolean;
};

const CONSENT = [
  {
    value: "auto",
    label: "Follow the site's cookie banner (recommended)",
    help: "The chat always works. Behaviour tracking and suggestions wait until the visitor accepts preference or marketing cookies in Complianz, Cookiebot or CookieYes. Without a banner, behaviour is kept for one visit only.",
  },
  {
    value: "required",
    label: "Wait for consent",
    help: (
      <>
        The widget doesn&apos;t appear or store anything until the visitor consents through your banner, or your site calls{" "}
        <code>Concierge.consent(true)</code>. If that call can run before the widget script loads, use{" "}
        <code>(window.Concierge = window.Concierge || {"{ q: [] }"}).q.push([&quot;consent&quot;, true])</code> instead.
      </>
    ),
  },
  { value: "off", label: "Don't wait", help: "Behaviour is tracked for one visit from the start, as before." },
] as const;

export function EmailSettingsForm({
  siteId,
  initial,
  canAutoSend,
  domain,
  siteName,
  booking = false,
}: {
  /** Booking site: only the privacy settings show; the follow-up email values are still submitted unchanged. */
  booking?: boolean;
  siteId: string;
  initial: Initial;
  canAutoSend: boolean;
  domain: string | null;
  siteName: string;
}) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(
    saveEmailSettingsAction.bind(null, siteId),
    {},
  );
  const { dirty, formProps } = useDirty();
  return (
    <SettingsCard id="email" title={booking ? "Privacy" : "Email & privacy"}>
      <form action={action} {...formProps} className="settings-body">
        <div className="settings-group" hidden={booking}>
          <h4>Follow-up emails</h4>
          <Choice
            type="checkbox"
            name="emailAsk"
            label="Ask visitors for their email during a chat"
            help="Follow-up emails start once your sending domain is verified."
            defaultChecked={initial.emailAsk}
          />

          <fieldset>
            <legend>How are follow-up emails sent?</legend>
            <div className="choices">
              <Choice
                name="emailMode"
                value="approval"
                label="Approval queue (recommended)"
                help="Each email waits in Emails → Queue until you approve it."
                defaultChecked={initial.emailMode !== "automatic" || !canAutoSend}
              />
              <Choice
                name="emailMode"
                value="automatic"
                label="Automatic"
                help={canAutoSend ? "Emails go out as soon as they're written." : "Needs the Growth plan"}
                defaultChecked={initial.emailMode === "automatic" && canAutoSend}
                disabled={!canAutoSend}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend>How often</legend>
            <p className="inline-fields">
              Send at most
              <input
                name="emailMaxPerPerson"
                type="number"
                min={1}
                max={10}
                defaultValue={initial.emailMaxPerPerson}
                aria-label="Emails per person"
                className="w-16"
              />
              emails per person, every
              <input
                name="emailIntervalDays"
                type="number"
                min={1}
                max={30}
                defaultValue={initial.emailIntervalDays}
                aria-label="Days between emails"
                className="w-16"
              />
              days
            </p>
          </fieldset>

          <div className="field-row">
            <div className="field">
              <label htmlFor="email-from-name">From name</label>
              <input name="emailFromName" id="email-from-name" defaultValue={initial.emailFromName} maxLength={60} placeholder={siteName} />
            </div>
            <div className="field">
              <label htmlFor="email-from-local">From address</label>
              <span className="input-affix">
                <input
                  name="emailFromLocal"
                  id="email-from-local"
                  defaultValue={initial.emailFromLocal}
                  required
                  pattern="[A-Za-z0-9][A-Za-z0-9._\-]{0,63}"
                  aria-label="From address, before the @"
                />
                <span>@{domain ?? "your domain"}</span>
              </span>
            </div>
          </div>
        </div>

        <div className="settings-group">
          <h4>Privacy</h4>
          <div className="field">
            <label htmlFor="retention-months">{booking ? "Keep appointment requests and conversations for" : "Keep conversations and email data for"}</label>
            <select
              name="retentionMonths"
              id="retention-months"
              defaultValue={String(initial.retentionMonths)}
              aria-describedby="retention-help"
              className="self-start"
            >
              <option value="6">6 months</option>
              <option value="12">12 months</option>
              <option value="24">24 months</option>
              <option value="36">36 months</option>
            </select>
            <p id="retention-help" className="field-hint">
              Older data is deleted every night. People who are still subscribed are kept.
            </p>
          </div>

          <fieldset>
            <legend>Cookie consent</legend>
            <div className="choices">
              {CONSENT.map((o) => (
                <Choice
                  key={o.value}
                  name="consentMode"
                  value={o.value}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.consentMode === o.value}
                />
              ))}
            </div>
          </fieldset>
        </div>

        <FormFooter label={booking ? "Save privacy" : "Save email & privacy"} pending={pending} state={state} savedText={booking ? "Privacy settings saved." : "Email & privacy settings saved."} dirty={dirty} />
      </form>
    </SettingsCard>
  );
}
