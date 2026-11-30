"use client";

import { useActionState } from "react";
import type { DnsRecord } from "@/lib/email/provider";
import {
  addSendingDomainAction,
  refreshSendingDomainAction,
  removeSendingDomainAction,
  type SettingsState,
} from "./actions";
import { CopyValue, FormFooter, SettingsCard } from "./parts";

type Status = "none" | "pending" | "verified" | "failed";

type Props = {
  siteId: string;
  domain: string | null;
  status: Status;
  suggested: string;
  fromLocal: string;
  records: DnsRecord[];
};

/** The domain's state as a badge in the card's header strip. */
const DOMAIN_STATUS: Record<Status, { label: string; badge: string }> = {
  none: { label: "Not set up", badge: "badge" },
  pending: { label: "Waiting for DNS", badge: "badge badge-warn" },
  verified: { label: "Verified", badge: "badge badge-ok" },
  failed: { label: "Check failed", badge: "badge badge-crit" },
};

const RECORD_BADGE: Record<string, string> = { verified: "badge badge-ok", failed: "badge badge-crit" };

export function SendingDomain({ siteId, domain, status, suggested, fromLocal, records }: Props) {
  const [addState, add, adding] = useActionState<SettingsState, FormData>(addSendingDomainAction.bind(null, siteId), {});
  const [checkState, check, checking] = useActionState<SettingsState>(refreshSendingDomainAction.bind(null, siteId), {});
  const remove = removeSendingDomainAction.bind(null, siteId);
  const current = !domain ? "none" : status;
  const badge = <span className={DOMAIN_STATUS[current].badge}>{DOMAIN_STATUS[current].label}</span>;

  if (!domain || status === "none") {
    return (
      <SettingsCard id="sending-domain" title="Sending domain" status={badge}>
        <form action={add} className="settings-body">
          <p className="text-ink-muted">Follow-up emails are sent from your own domain once it&apos;s verified.</p>
          <div className="field">
            <label htmlFor="sending-domain-input">Sending domain</label>
            <input name="domain" id="sending-domain-input" defaultValue={suggested} required className="font-mono sm:max-w-sm" />
          </div>
          <FormFooter label="Set up" pending={adding} pendingText="Setting up…" state={addState} />
        </form>
      </SettingsCard>
    );
  }

  if (status === "verified") {
    return (
      <SettingsCard id="sending-domain" title="Sending domain" status={badge}>
        <div className="settings-body">
          <p className="domain-line">
            <span className="lamp lamp-ok" aria-hidden="true" />
            <span>
              Emails are sent from {fromLocal}@{domain}.
            </span>
          </p>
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
    <SettingsCard id="sending-domain" title="Sending domain" status={badge}>
      <div className="settings-body">
        <p className="domain-name">{domain}</p>
        {status === "failed" && (
          <p className="notice notice-crit">
            <span className="lamp lamp-crit" aria-hidden="true" />
            <span>The last check failed. Check the records below.</span>
          </p>
        )}
        {records.length > 0 ? (
          <>
            <p>Add these records at your domain provider, then check. It can take up to a few hours.</p>
            <div className="dns-records table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Name</th>
                    <th>Value</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {records.map((r) => {
                    const value = `${r.priority !== undefined ? `${r.priority} ` : ""}${r.value}`;
                    return (
                      <tr key={`${r.type}-${r.name}-${r.value}`}>
                        <td className="dns-type">{r.type}</td>
                        <td data-label="Name">
                          <span className="dns-value">
                            <code>{r.name}</code>
                            <CopyValue value={r.name} what={`${r.type} record name`} />
                          </span>
                        </td>
                        <td data-label="Value">
                          <span className="dns-value">
                            <code>{value}</code>
                            <CopyValue value={value} what={`${r.type} record value`} />
                          </span>
                        </td>
                        <td className="dns-status">
                          <span className={RECORD_BADGE[r.status] ?? "badge badge-warn"}>{r.status}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="notice">
            <span className="lamp" aria-hidden="true" />
            <span>
              The DNS records for this domain couldn&apos;t be loaded right now. Check again, or reload this page in a few
              minutes.
            </span>
          </p>
        )}
        <div className="settings-foot">
          {checkState.error && !checking && (
            <p role="alert" className="settings-error">
              <span className="lamp lamp-crit" aria-hidden="true" />
              <span>{checkState.error}</span>
            </p>
          )}
          <form action={check}>
            <button type="submit" disabled={checking} aria-busy={checking || undefined} className="btn-primary">
              Check now
            </button>
          </form>
          <form action={remove}>
            <button type="submit" className="btn-danger-quiet">
              Remove
            </button>
          </form>
          <p role="status" className="settings-status">
            {checking ? "Checking…" : checkState.saved ? "Checked. Not verified yet." : ""}
          </p>
        </div>
      </div>
    </SettingsCard>
  );
}
