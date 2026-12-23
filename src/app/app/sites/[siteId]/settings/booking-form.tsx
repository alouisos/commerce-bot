"use client";

import { useActionState } from "react";
import { saveBookingSettingsAction, type SettingsState } from "./actions";
import { Choice, FormFooter, SettingsCard, useDirty } from "./parts";

type Initial = {
  purpose: "assistant" | "booking";
  bookingsEmail: string;
  clinicPhone: string;
  clinicAddress: string;
  clinicWebsite: string;
  privacyUrl: string;
};

export function BookingForm({ siteId, initial }: { siteId: string; initial: Initial }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveBookingSettingsAction.bind(null, siteId), {});
  const { dirty, formProps } = useDirty();
  return (
    <SettingsCard id="bookings" title="Appointment requests">
      <form action={action} {...formProps} className="settings-body">
        <Choice
          type="checkbox"
          name="bookingMode"
          label="Booking mode"
          help="The widget shows a short request form instead of the chat: name, email, phone and best time to call. No AI is used. The clinic gets the request by email and calls the visitor back."
          defaultChecked={initial.purpose === "booking"}
        />
        {initial.purpose === "assistant" && (
          <p className="field-hint">These details are used when booking mode is on.</p>
        )}
        <div className="field-row">
          <div className="field">
            <label htmlFor="clinic-phone">Clinic phone</label>
            <input name="clinicPhone" id="clinic-phone" type="tel" defaultValue={initial.clinicPhone} maxLength={40} />
          </div>
          <div className="field">
            <label htmlFor="bookings-email">Send requests to</label>
            <input
              name="bookingsEmail"
              id="bookings-email"
              type="email"
              defaultValue={initial.bookingsEmail}
              maxLength={320}
              aria-describedby="bookings-email-help"
            />
          </div>
        </div>
        <p id="bookings-email-help" className="field-hint">
          Use the email of a member of this account. Leave it empty to send requests to the account owners.
        </p>
        <div className="field">
          <label htmlFor="clinic-address">Clinic address</label>
          <input name="clinicAddress" id="clinic-address" defaultValue={initial.clinicAddress} maxLength={300} />
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="clinic-website">Clinic website</label>
            <input name="clinicWebsite" id="clinic-website" type="url" defaultValue={initial.clinicWebsite} maxLength={500} />
          </div>
          <div className="field">
            <label htmlFor="privacy-url">Privacy policy link</label>
            <input name="privacyUrl" id="privacy-url" type="url" defaultValue={initial.privacyUrl} maxLength={500} />
          </div>
        </div>
        <FormFooter label="Save appointment settings" pending={pending} state={state} savedText="Appointment settings saved." dirty={dirty} />
      </form>
    </SettingsCard>
  );
}
