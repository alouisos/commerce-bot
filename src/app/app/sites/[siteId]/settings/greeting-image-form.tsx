"use client";

import { useActionState } from "react";
import { removeGreetingImageAction, uploadGreetingImageAction, type SettingsState } from "./actions";
import { FormFooter, SettingsCard } from "./parts";

export function GreetingImageForm({ siteId, hasImage, version }: { siteId: string; hasImage: boolean; version: string }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(
    uploadGreetingImageAction.bind(null, siteId),
    {},
  );
  return (
    <SettingsCard id="button-image" title="Chat button image">
      <div className="settings-body">
        <p className="text-ink-muted">Shown as the round chat button on your website. Square images work best.</p>
        <div className="image-field">
          <div className="image-preview">
            {hasImage ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/app/sites/${siteId}/settings/greeting-image?v=${encodeURIComponent(version)}`}
                alt="Concierge icon preview"
              />
            ) : (
              <span>No icon image yet.</span>
            )}
          </div>
          <div className="image-actions">
            <form action={action} className="flex flex-col gap-3">
              <div className="field">
                <label htmlFor="greeting-image">Upload an image (PNG, JPEG or WEBP, up to 2 MB)</label>
                <input name="image" id="greeting-image" type="file" accept="image/png,image/jpeg,image/webp" required />
              </div>
              <FormFooter
                label={hasImage ? "Replace image" : "Upload image"}
                pending={pending}
                pendingText="Uploading…"
                state={state}
                savedText="Image saved."
                plain
              />
            </form>
            {hasImage && (
              <form action={removeGreetingImageAction.bind(null, siteId)}>
                <button type="submit" className="btn-sm btn-danger-quiet">
                  Remove image
                </button>
              </form>
            )}
          </div>
        </div>
      </div>
    </SettingsCard>
  );
}
