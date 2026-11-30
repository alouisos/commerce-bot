"use client";

import { useActionState } from "react";
import { connectStoreAction, disconnectStoreAction, type SettingsState } from "./actions";
import { FormFooter, SettingsCard } from "./parts";

type Summary = { storeUrl: string; keyLast4: string; status: "connected" | "failing"; lastError: string | null };

export function StoreConnection({
  siteId,
  defaultUrl,
  summary,
}: {
  siteId: string;
  defaultUrl: string;
  summary: Summary | null;
}) {
  const [state, connect, connecting] = useActionState<SettingsState, FormData>(connectStoreAction.bind(null, siteId), {});
  const remove = disconnectStoreAction.bind(null, siteId);

  if (summary) {
    const failing = summary.status === "failing";
    return (
      <SettingsCard
        id="sales-tracking"
        title="Sales tracking"
        status={<span className={failing ? "badge badge-crit" : "badge badge-ok"}>{failing ? "Failing" : "Connected"}</span>}
      >
        <div className="settings-body">
          <p className="domain-line">
            <span className={failing ? "lamp lamp-crit" : "lamp lamp-ok"} aria-hidden="true" />
            <span>
              Connected to {summary.storeUrl} · key ending {summary.keyLast4}
            </span>
          </p>
          {failing && (
            <p role="alert" className="notice notice-crit">
              <span className="lamp lamp-crit" aria-hidden="true" />
              <span>
                {summary.lastError} Reconnect with a new key.
              </span>
            </p>
          )}
          <form action={remove} className="settings-foot settings-foot-plain">
            <button type="submit" className="btn-danger-quiet">
              Remove
            </button>
          </form>
        </div>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard id="sales-tracking" title="Sales tracking" status={<span className="badge">Not connected</span>}>
      <form action={connect} className="settings-body">
        <p className="text-ink-muted">
          In WordPress: WooCommerce → Settings → Advanced → REST API → Add key, with Read permission.
        </p>
        <div className="field">
          <label htmlFor="store-url">Store address</label>
          <input name="storeUrl" id="store-url" defaultValue={defaultUrl} required />
        </div>
        <div className="field-row">
          <div className="field">
            <label htmlFor="consumer-key">Consumer key</label>
            <input name="consumerKey" id="consumer-key" required autoComplete="off" spellCheck={false} className="font-mono" />
          </div>
          <div className="field">
            <label htmlFor="consumer-secret">Consumer secret</label>
            <input
              name="consumerSecret"
              id="consumer-secret"
              type="password"
              required
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
            />
          </div>
        </div>
        <p className="field-hint">
          Not on WooCommerce? Sales are still counted from your order-confirmation page, without amounts.
        </p>
        <FormFooter label="Connect WooCommerce" pending={connecting} pendingText="Connecting…" state={state} />
      </form>
    </SettingsCard>
  );
}
