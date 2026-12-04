// The models an owner can choose for a site's visitor chat and its suggestions (`sites.chat_model`,
// `sites.suggestion_model`; null there means the server's CHAT_MODEL). No server-only imports: the settings
// form and the test chat use these too.

export const MODEL_CHOICES = ["claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export type ModelChoice = (typeof MODEL_CHOICES)[number];

export const MODEL_OPTIONS: { value: ModelChoice; label: string; help: string }[] = [
  {
    value: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    help: "The strongest writing and judgement, at the standard cost.",
  },
  {
    value: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    help: "About 20 times cheaper per message, with simpler writing.",
  },
];

export function isModelChoice(v: unknown): v is ModelChoice {
  return typeof v === "string" && (MODEL_CHOICES as readonly string[]).includes(v);
}

/** The model a site's stored choice selects: the choice when it is one, else `fallback` (the server default). */
export function chosenModel(stored: unknown, fallback: string): string {
  return isModelChoice(stored) ? stored : fallback;
}

/** A model id as owners see it. */
export function modelLabel(model: string): string {
  return MODEL_OPTIONS.find((o) => o.value === model)?.label ?? model;
}

/**
 * The request fields that turn on Anthropic's server-side refusal fallback, for the models that have one.
 * Claude Haiku 5.5 has none: its declines stay declined and a list of fallback models is a 400, so it gets
 * no fallback fields and a decline is handled like any other refusal.
 */
export function refusalFallback(model: string): { betas: ["server-side-fallback-2026-07-01"]; fallbacks: "default" } | Record<string, never> {
  return model.startsWith("claude-haiku-") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" };
}
