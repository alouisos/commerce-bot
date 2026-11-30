"use client";

import { useId, useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon } from "@/components/icons";
import type { SettingsState } from "./actions";

/**
 * One settings card: a ruled panel with the teal header strip, an optional status badge in the strip,
 * and an id the section index links to.
 */
export function SettingsCard({
  id,
  title,
  status,
  danger = false,
  children,
}: {
  id: string;
  title: string;
  status?: ReactNode;
  danger?: boolean;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={danger ? "panel panel-danger settings-card" : "panel settings-card"}>
      <header className="panel-head">
        <h3 id={`${id}-title`}>{title}</h3>
        {status}
      </header>
      {children}
    </section>
  );
}

/** Tracks whether a form has been edited since it was last submitted. */
export function useDirty() {
  const [dirty, setDirty] = useState(false);
  return {
    dirty,
    markDirty: () => setDirty(true),
    /** Spread on the <form>: any edit marks it dirty, submitting clears it. */
    formProps: { onInput: () => setDirty(true), onChange: () => setDirty(true), onSubmit: () => setDirty(false) },
  };
}

/**
 * The foot of a form: its one primary action and a live status line (saving, saved, unsaved changes).
 * It sticks to the bottom of the viewport while the form is taller than the screen.
 */
export function FormFooter({
  label,
  pending,
  state,
  savedText,
  dirty = false,
  danger = false,
  pendingText = "Saving…",
  plain = false,
}: {
  /** Not a full-width sticky bar: the footer sits inside a narrower column. */
  plain?: boolean;
  label: string;
  pendingText?: string;
  pending: boolean;
  state: SettingsState;
  savedText?: string;
  dirty?: boolean;
  danger?: boolean;
}) {
  const status = pending ? pendingText : dirty ? "Unsaved changes" : state.saved && savedText ? savedText : "";
  const saved = !pending && !dirty && state.saved && savedText;
  return (
    <div className={plain ? "settings-foot settings-foot-plain" : "settings-foot"}>
      {state.error && !pending && (
        <p role="alert" className="settings-error">
          <span className="lamp lamp-crit" aria-hidden="true" />
          <span>{state.error}</span>
        </p>
      )}
      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={danger ? "btn-danger" : "btn-primary"}>
        {label}
      </button>
      <p role="status" className={saved ? "settings-status settings-status-ok" : "settings-status"}>
        {saved && <CheckIcon />}
        {status}
      </p>
    </div>
  );
}

/** A radio option as a full-width row: the whole row selects, the help line describes it. */
export function Choice({
  name,
  value,
  label,
  help,
  defaultChecked,
  disabled,
  type = "radio",
}: {
  name: string;
  value?: string;
  label: ReactNode;
  help?: ReactNode;
  defaultChecked?: boolean;
  disabled?: boolean;
  type?: "radio" | "checkbox";
}) {
  const id = useId();
  return (
    <label className="choice">
      <input
        type={type}
        name={name}
        value={value}
        defaultChecked={defaultChecked}
        disabled={disabled}
        aria-labelledby={`${id}-l`}
        aria-describedby={help ? `${id}-h` : undefined}
      />
      <span id={`${id}-l`} className="choice-label">
        {label}
      </span>
      {help && (
        <span id={`${id}-h`} className="choice-help">
          {help}
        </span>
      )}
    </label>
  );
}

/** A small button that copies a machine value (a DNS name or record) to the clipboard. */
export function CopyValue({ value, what }: { value: string; what: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the value is still selectable in the cell.
    }
  }
  return (
    <button type="button" onClick={copy} className="btn-sm btn-ghost copy-value" aria-label={`Copy ${what}`} title={`Copy ${what}`}>
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </button>
  );
}
