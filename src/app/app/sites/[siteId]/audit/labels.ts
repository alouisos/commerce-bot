// Plain words for the audit's internal names, shared by the page and its client components (no server imports).
import type { FindingKind, LikelyCause } from "@/lib/audit/types";

export const FINDING_LABELS: Record<FindingKind, string> = {
  wrong_fact: "Wrong fact",
  unsupported_claim: "Says something your shop information doesn't",
  talks_out_of_products: "Talks the visitor out of products",
  breaks_shop_rule: "Breaks one of your rules",
  misses_expectation: "Misses what a good answer must do",
  misses_question: "Doesn't answer the question",
  tone: "Off tone",
  pushy: "Too pushy",
  other: "Other",
};

/** Completes "Likely cause: …". Unclear causes are not shown. */
export const CAUSE_LABELS: Record<Exclude<LikelyCause, "unclear">, string> = {
  missing_knowledge: "the bot doesn't have this information",
  wrong_passages: "the right information exists, but the bot wasn't given it",
  shop_rules: "your guardrails",
  answer_style: "the answer style",
  personality: "the personality",
  model: "the model",
};

export type ChangeLever = "guardrails" | "personality" | "personalityNotes" | "answerStyle" | "chatModel" | "knowledge";

export const LEVER_LABELS: Record<ChangeLever, string> = {
  guardrails: "Guardrails",
  personality: "Personality",
  personalityNotes: "Personality notes",
  answerStyle: "Answer style",
  chatModel: "Model",
  knowledge: "Knowledge",
};

export const ORIGIN_LABELS = {
  suggested: "Suggested",
  visitor: "From a visitor",
  owner: "Yours",
  fix: "From a fix",
} as const;

export const GUARDRAILS_MAX = 2000;

/** "1 question", "3 questions". */
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
