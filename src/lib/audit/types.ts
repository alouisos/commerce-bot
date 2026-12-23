import type { AnswerStyle } from "@/lib/chat/style";
import type { Personality } from "@/lib/chat/personality";

export type AuditTurn = { role: "user" | "assistant"; content: string };

/** The levers an audit run was made with, kept so a result can be read against them later. */
export type LeverSnapshot = {
  answerStyle: AnswerStyle;
  personality: Personality;
  personalityNotes: string;
  guardrails: string;
  chatModel: string;
  sourceWeight: number;
};

export type FindingKind =
  | "wrong_fact"
  | "unsupported_claim"
  | "talks_out_of_products"
  | "breaks_shop_rule"
  | "misses_expectation"
  | "misses_question"
  | "tone"
  | "pushy"
  | "other";

export type LikelyCause =
  | "missing_knowledge"
  | "wrong_passages"
  | "shop_rules"
  | "answer_style"
  | "personality"
  | "model"
  | "unclear";

export type AuditFinding = { kind: FindingKind; explanation: string };
