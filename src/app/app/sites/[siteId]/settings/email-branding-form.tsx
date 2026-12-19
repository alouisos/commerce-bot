"use client";

import { useActionState } from "react";
import {
  removeEmailLogoAction,
  savePostalAddressAction,
  uploadEmailLogoAction,
  type SettingsState,
} from "./actions";
import { FormFooter, SettingsCard } from "./parts";

type Props = {
  siteId: string;
  logoUrl: string | null;
  postalAddress: string;
  /** A follow-up email with sample text, rendered exactly as customers get it. */
  previewHtml: string;
};

export function EmailBrandingForm({ siteId, logoUrl, postalAddress, previewHtml }: Props) {
  const [logoState, uploadLogo, uploading] = useActionState<SettingsState, FormData>(
    uploadEmailLogoAction.bind(null, siteId),
    {},
  );
  const [addressState, saveAddress, saving] = useActionState<SettingsState, FormData>(
    savePostalAddressAction.bind(null, siteId),
    {},
  );

  return (
    <SettingsCard id="email-branding" title="Email branding">
      <div className="settings-body">
        <p className="text-ink-muted">
          Every email to your customers carries your logo, your accent colour from the chat settings and your address.
        </p>

        <div className="image-field">
          <div className="image-preview image-preview-logo">
            {logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={logoUrl} alt="Your email logo" />
            ) : (
              <span>No logo yet. Emails show your shop&apos;s name.</span>
            )}
          </div>
          <div className="image-actions">
            <form action={uploadLogo} className="flex flex-col gap-3">
              <div className="field">
                <label htmlFor="email-logo">Logo (PNG or JPEG, up to 2 MB)</label>
                <input name="logo" id="email-logo" type="file" accept="image/png,image/jpeg" required aria-describedby="email-logo-help" />
                <p id="email-logo-help" className="field-hint">
                  Shown 40 pixels tall. A wide logo on a transparent or white background works best.
                </p>
              </div>
              <FormFooter
                label={logoUrl ? "Replace logo" : "Upload logo"}
                pending={uploading}
                pendingText="Uploading…"
                state={logoState}
                savedText="Logo saved."
                plain
              />
            </form>
            {logoUrl && (
              <form action={removeEmailLogoAction.bind(null, siteId)}>
                <button type="submit" className="btn-sm btn-danger-quiet">
                  Remove logo
                </button>
              </form>
            )}
          </div>
        </div>

        <form action={saveAddress} className="flex flex-col gap-3">
          <div className="field">
            <label htmlFor="postal-address">Postal address</label>
            <textarea
              name="postalAddress"
              id="postal-address"
              defaultValue={postalAddress}
              rows={3}
              maxLength={300}
              placeholder={"Street and number\nPostcode and city\nCountry"}
              aria-describedby="postal-address-help"
            />
            <p id="postal-address-help" className="field-hint">
              Printed small at the bottom of every email. EU and US rules expect it in marketing email, and it tells
              people the email comes from a real shop.
            </p>
          </div>
          <FormFooter label="Save address" pending={saving} state={addressState} savedText="Address saved." plain />
        </form>

        <div className="field">
          <p className="text-sm text-ink-muted">Preview, with sample text</p>
          <iframe className="email-preview" title="Preview of a follow-up email" srcDoc={previewHtml} sandbox="" />
        </div>
      </div>
    </SettingsCard>
  );
}
