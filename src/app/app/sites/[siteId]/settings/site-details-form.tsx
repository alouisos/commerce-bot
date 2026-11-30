"use client";

import { useActionState } from "react";
import { saveSiteDetailsAction, type SettingsState } from "./actions";
import { FormFooter, SettingsCard, useDirty } from "./parts";

export function SiteDetailsForm({ siteId, name, baseUrl }: { siteId: string; name: string; baseUrl: string }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveSiteDetailsAction.bind(null, siteId), {});
  const { dirty, formProps } = useDirty();
  return (
    <SettingsCard id="website" title="Website">
      <form action={action} {...formProps} className="settings-body">
        <div className="field-row">
          <div className="field">
            <label htmlFor="site-name">Name</label>
            <input name="name" id="site-name" defaultValue={name} required maxLength={100} />
          </div>
          <div className="field">
            <label htmlFor="site-url">Website URL</label>
            <input name="baseUrl" id="site-url" type="url" defaultValue={baseUrl} required aria-describedby="site-url-help" />
          </div>
        </div>
        <p id="site-url-help" className="field-hint">
          Changing the URL updates the allowed origins (any you added by hand are kept) and re-crawls the website.
        </p>
        <FormFooter label="Save website" pending={pending} state={state} savedText="Website saved." dirty={dirty} />
      </form>
    </SettingsCard>
  );
}
