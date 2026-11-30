"use client";

import { useActionState } from "react";
import { saveBuyerEmailsAction, type SettingsState } from "./actions";
import { Choice, FormFooter, SettingsCard, useDirty } from "./parts";

export function BuyerEmailsForm({
  siteId,
  mode,
  canAutoSend,
  paused = false,
}: {
  siteId: string;
  mode: "off" | "approval" | "automatic";
  canAutoSend: boolean;
  /** The owner AI budget is used up: drafting is on hold until next month. */
  paused?: boolean;
}) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveBuyerEmailsAction.bind(null, siteId), {});
  const { dirty, formProps } = useDirty();
  const current = mode === "automatic" && !canAutoSend ? "approval" : mode;
  return (
    <SettingsCard id="buyer-emails" title="Buyer emails">
      <form action={action} {...formProps} className="settings-body">
        <p className="text-ink-muted">
          Emails every customer who buys, about the products they bought. It&apos;s your responsibility that customers were
          offered an opt-out at checkout; every email includes one-click unsubscribe.
        </p>
        {paused && (
          <p role="status" className="notice notice-warn">
            <span className="lamp lamp-warn" aria-hidden="true" />
            <span>Buyer emails are paused until next month: this month&apos;s owner AI budget is used up.</span>
          </p>
        )}
        <fieldset>
          <legend>How are buyer emails sent?</legend>
          <div className="choices">
            <Choice name="buyerEmails" value="off" label="Off" help="No emails to buyers." defaultChecked={current === "off"} />
            <Choice
              name="buyerEmails"
              value="approval"
              label="Approval queue (recommended)"
              help="Each email waits in Buyers → Queue until you approve it."
              defaultChecked={current === "approval"}
            />
            <Choice
              name="buyerEmails"
              value="automatic"
              label="Automatic"
              help={canAutoSend ? "Emails go out as soon as they're written." : "Needs the Growth plan"}
              defaultChecked={current === "automatic"}
              disabled={!canAutoSend}
            />
          </div>
        </fieldset>
        <FormFooter label="Save buyer emails" pending={pending} state={state} savedText="Buyer email settings saved." dirty={dirty} />
      </form>
    </SettingsCard>
  );
}
