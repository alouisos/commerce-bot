"use client";

import { useActionState } from "react";
import { deleteSiteAction, type SettingsState } from "./actions";
import { FormFooter, SettingsCard } from "./parts";

export function DeleteSiteForm({ siteId, name }: { siteId: string; name: string }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(deleteSiteAction.bind(null, siteId), {});
  return (
    <SettingsCard id="delete" title="Delete website" danger>
      <form action={action} className="settings-body">
        <p>
          This permanently deletes <strong>{name}</strong>: its settings, knowledge base and uploaded files,
          conversations and leads. The widget stops working on the website. This cannot be undone.
        </p>
        <div className="field">
          <label htmlFor="confirm-name">Type the website&apos;s name to confirm</label>
          <input name="confirmName" id="confirm-name" required autoComplete="off" className="sm:max-w-sm" />
        </div>
        <FormFooter label="Delete website" pending={pending} pendingText="Deleting…" state={state} danger />
      </form>
    </SettingsCard>
  );
}
