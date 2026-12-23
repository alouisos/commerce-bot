"use client";

import { useActionState, useRef, useState } from "react";
import { MODEL_OPTIONS, type ModelChoice } from "@/lib/ai/models";
import { PERSONALITIES, PERSONALITY_NOTES_MAX, PERSONALITY_PRESETS, type Personality } from "@/lib/chat/personality";
import { SOURCE_WEIGHT_OPTIONS } from "@/lib/chat/sources";
import { ANSWER_STYLE_OPTIONS, type AnswerStyle } from "@/lib/chat/style";
import { PRESETS } from "@/shared/prompt-rules";
import type { Proactivity } from "@/shared/widget-protocol";
import { saveSettingsAction, type SettingsState } from "./actions";
import { Choice, FormFooter, SettingsCard, useDirty } from "./parts";

type Initial = {
  botName: string;
  accentColor: string;
  corner: "bottom-right" | "bottom-left";
  defaultLanguage: string;
  guardrails: string;
  personality: Personality;
  personalityNotes: string;
  allowedOrigins: string[];
  greetings: { language: string; message: string }[];
  proactivity: Proactivity;
  sourceWeight: number;
  answerStyle: AnswerStyle;
  /** The model in effect (the stored choice, else the server default); null when that isn't a choice. */
  chatModel: ModelChoice | null;
  suggestionModel: ModelChoice | null;
};

const perVisit = (level: "gentle" | "active" | "eager") => PRESETS[level]!.maxPerVisit;

const PROACTIVITY = [
  { value: "off", label: "Off", help: "Only answers when a visitor opens the chat." },
  {
    value: "gentle",
    label: "Gentle",
    help: `Occasional suggestions when the visitor's interest is clear. At most ${perVisit("gentle")} per visit.`,
  },
  {
    value: "active",
    label: "Active (recommended)",
    help: `Suggests sooner and keeps helping after a chat. Up to ${perVisit("active")} per visit.`,
  },
  {
    value: "eager",
    label: "Eager",
    help: `Offers help on almost every page, soon after it opens. Up to ${perVisit("eager")} per visit. A visitor who says no is still left alone.`,
  },
] as const;

/** `booking`: the AI controls are hidden (their values are still submitted, so a save leaves them as they are). */
export function SettingsForm({ siteId, initial, booking = false }: { siteId: string; initial: Initial; booking?: boolean }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(saveSettingsAction.bind(null, siteId), {});
  const [rows, setRows] = useState(initial.greetings.map((g, i) => ({ ...g, id: i })));
  const [nextId, setNextId] = useState(rows.length);
  const [accent, setAccent] = useState(initial.accentColor);
  const accentInput = useRef<HTMLInputElement>(null);
  const { dirty, markDirty, formProps } = useDirty();

  return (
    <SettingsCard id="widget" title={booking ? "Widget and intro" : "Chat widget"}>
      <form
        action={action}
        {...formProps}
        // React resets the fields after a save; the swatch label follows once the reset has landed.
        onReset={() => setTimeout(() => accentInput.current && setAccent(accentInput.current.value))}
        className="settings-body"
      >
        <div className="settings-group">
          <h4>Appearance</h4>
          <div className="field">
            <label htmlFor="bot-name">Bot name</label>
            <input name="botName" id="bot-name" defaultValue={initial.botName} required maxLength={40} aria-describedby="bot-name-help" />
            <p id="bot-name-help" className="field-hint">
              Shown at the top of the chat window, and the name the bot uses for itself.
            </p>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor="accent-color">Accent colour</label>
              <span className="color-field">
                <input
                  name="accentColor"
                  id="accent-color"
                  type="color"
                  ref={accentInput}
                  defaultValue={initial.accentColor}
                  onInput={(e) => setAccent(e.currentTarget.value)}
                />
                <code aria-hidden="true">{accent}</code>
              </span>
            </div>
            <div className="field">
              <label htmlFor="corner">Corner</label>
              <select name="corner" id="corner" defaultValue={initial.corner}>
                <option value="bottom-right">Bottom right</option>
                <option value="bottom-left">Bottom left</option>
              </select>
            </div>
          </div>
        </div>

        <div hidden={booking}>
        <div className="settings-group">
          <h4>Behaviour</h4>
          <fieldset>
            <legend>Personality</legend>
            <div className="choices choices-2">
              {PERSONALITIES.map((p) => (
                <Choice
                  key={p}
                  name="personality"
                  value={p}
                  label={PERSONALITY_PRESETS[p].label}
                  help={PERSONALITY_PRESETS[p].help}
                  defaultChecked={initial.personality === p}
                />
              ))}
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="personality-notes">In your own words (optional)</label>
            <textarea
              name="personalityNotes"
              id="personality-notes"
              defaultValue={initial.personalityNotes}
              maxLength={PERSONALITY_NOTES_MAX}
              rows={3}
              placeholder="e.g. Talks like a friendly local barista. Calls customers by their first name if they give it. Loves a coffee pun."
              aria-describedby="personality-help"
            />
            <p id="personality-help" className="field-hint">
              Changes how the bot sounds, not what it is allowed to say. Your guardrails and its safety rules still apply.
            </p>
          </div>
          <fieldset>
            <legend>How proactive should the bot be?</legend>
            <div className="choices">
              {PROACTIVITY.map((o) => (
                <Choice
                  key={o.value}
                  name="proactivity"
                  value={o.value}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.proactivity === o.value}
                />
              ))}
            </div>
          </fieldset>
          <div className="field">
            <label htmlFor="guardrails">Guardrails</label>
            <textarea
              name="guardrails"
              id="guardrails"
              defaultValue={initial.guardrails}
              maxLength={2000}
              rows={4}
              placeholder="e.g. Never give medical advice; suggest seeing a dermatologist."
            />
          </div>
        </div>

        <div className="settings-group">
          <h4>Answers</h4>
          <fieldset aria-describedby="source-weight-help">
            <legend>Answer sources</legend>
            <p id="source-weight-help" className="field-hint">
              Where the bot looks first: your knowledge base (the documents, notes and images you added) or your
              website&apos;s pages. It also decides which one wins when they disagree. To compare them without saving,
              use Ask, Test the assistant.
            </p>
            <div className="choices">
              {SOURCE_WEIGHT_OPTIONS.map((o) => (
                <Choice
                  key={o.value}
                  name="sourceWeight"
                  value={String(o.value)}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.sourceWeight === o.value}
                />
              ))}
            </div>
          </fieldset>
          <fieldset aria-describedby="answer-style-help">
            <legend>Answer style</legend>
            <p id="answer-style-help" className="field-hint">
              How the bot talks about what it knows. Either way it takes product facts only from your website and
              knowledge base. To compare them without saving, use Ask, Test the assistant.
            </p>
            <div className="choices">
              {ANSWER_STYLE_OPTIONS.map((o) => (
                <Choice
                  key={o.value}
                  name="answerStyle"
                  value={o.value}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.answerStyle === o.value}
                />
              ))}
            </div>
          </fieldset>
          <fieldset aria-describedby="chat-model-help">
            <legend>AI model for chat replies</legend>
            <p id="chat-model-help" className="field-hint">
              The model that answers your visitors. A reply costs about $0.03 with Sonnet and about $0.002 with Haiku.
              Compare them on your own questions first: Ask, Test the assistant, &quot;Try with model&quot;.
            </p>
            <div className="choices">
              {MODEL_OPTIONS.map((o) => (
                <Choice
                  key={o.value}
                  name="chatModel"
                  value={o.value}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.chatModel === o.value}
                />
              ))}
            </div>
          </fieldset>
          <fieldset aria-describedby="suggestion-model-help">
            <legend>AI model for suggestions</legend>
            <p id="suggestion-model-help" className="field-hint">
              The model that writes the short suggestion bubbles on your pages. Each is one line, written once per
              page and reused for a week, so Haiku is usually enough. Changing it rewrites the suggestions.
            </p>
            <div className="choices">
              {MODEL_OPTIONS.map((o) => (
                <Choice
                  key={o.value}
                  name="suggestionModel"
                  value={o.value}
                  label={o.label}
                  help={o.help}
                  defaultChecked={initial.suggestionModel === o.value}
                />
              ))}
            </div>
          </fieldset>
        </div>
        </div>

        <div className="settings-group">
          <h4>Greetings</h4>
          <div className="field">
            <label htmlFor="default-language">Default language (two letters)</label>
            <input
              name="defaultLanguage"
              id="default-language"
              defaultValue={initial.defaultLanguage}
              required
              pattern="[a-z]{2}"
              className="w-20"
            />
          </div>
          <fieldset>
            <legend>Greeting message per language</legend>
            <div className="greeting-rows">
              {rows.map((r) => (
                <div key={r.id} className="greeting-row">
                  <input
                    name="greetingLanguage"
                    defaultValue={r.language}
                    aria-label="Language code"
                    pattern="[a-z]{2}"
                    required
                    className="greeting-lang"
                  />
                  <input
                    name="greetingMessage"
                    defaultValue={r.message}
                    aria-label={`Greeting (${r.language})`}
                    maxLength={280}
                    className="greeting-message"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setRows((rs) => rs.filter((x) => x.id !== r.id));
                      markDirty();
                    }}
                    aria-label={`Remove ${r.language} greeting`}
                    className="btn-sm btn-danger-quiet greeting-remove"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <div className="greeting-add">
              <button
                type="button"
                onClick={() => {
                  setRows((rs) => [...rs, { id: nextId, language: "", message: "" }]);
                  setNextId((n) => n + 1);
                  markDirty();
                }}
                className="btn-sm"
              >
                Add language
              </button>
              <p className="field-hint">Rows with an empty message are not saved.</p>
            </div>
          </fieldset>
        </div>

        <div className="settings-group">
          <h4>Where it runs</h4>
          <div className="field">
            <label htmlFor="allowed-origins">Allowed origins (one per line)</label>
            <textarea
              name="allowedOrigins"
              id="allowed-origins"
              defaultValue={initial.allowedOrigins.join("\n")}
              rows={3}
              className="font-mono"
              aria-describedby="allowed-origins-help"
            />
            <p id="allowed-origins-help" className="field-hint">
              The widget only works on pages from these addresses.
            </p>
          </div>
        </div>

        <FormFooter label="Save settings" pending={pending} state={state} savedText="Settings saved." dirty={dirty} />
      </form>
    </SettingsCard>
  );
}
