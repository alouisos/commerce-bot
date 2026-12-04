// Answer style: how the chat answers. Stored on the site as `answer_style`.

export const ANSWER_STYLES = ["sales", "factual"] as const;
export type AnswerStyle = (typeof ANSWER_STYLES)[number];

export const ANSWER_STYLE_OPTIONS: { value: AnswerStyle; label: string; help: string }[] = [
  {
    value: "sales",
    label: "Sales-focused (recommended)",
    help: "Confident and warm. Leads with what it can say, suggests a next step, and offers your team's advice instead of saying it doesn't know.",
  },
  {
    value: "factual",
    label: "Strictly factual",
    help: "Sticks to what your website and knowledge base say, and tells visitors when it isn't sure.",
  },
];

export function isAnswerStyle(v: unknown): v is AnswerStyle {
  return typeof v === "string" && (ANSWER_STYLES as readonly string[]).includes(v);
}

/** A stored or requested style; anything else is sales-focused, the default. */
export function toAnswerStyle(v: unknown): AnswerStyle {
  return isAnswerStyle(v) ? v : "sales";
}

export function answerStyleLabel(s: AnswerStyle): string {
  return ANSWER_STYLE_OPTIONS.find((o) => o.value === s)!.label.replace(" (recommended)", "");
}
