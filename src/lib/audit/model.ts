import { getAnthropic } from "@/lib/ai/anthropic";
import { refusalFallback } from "@/lib/ai/models";
import { meteredModel, type TokenUsage } from "@/lib/ai/pricing";
import { env } from "@/lib/env";

/** Every audit model call (reviewer, question suggestions, fix suggestions) uses this model. */
export const AUDIT_MODEL = "claude-sonnet-5-5";

/** One structured call. `content` is null on a refusal or a reply that isn't JSON; usage is returned either way. */
export type CallJson = (
  system: string,
  input: string,
  schema: object,
) => Promise<{ content: unknown; model: string; usage: TokenUsage }>;

const NO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** The fixed reply FAKE_MODEL gives, chosen by the schema's `title`. */
export function fakeAuditContent(schema: object): unknown {
  switch ((schema as { title?: string }).title) {
    case "review":
      return { verdict: "good", findings: [], likely_cause: null };
    case "suggest":
      return {
        cases: [
          { history: [], question: "Which shampoo is best for dry hair?", expectation: "Recommends a product from the catalogue and says why.", from_visitor: false },
          {
            history: [
              { role: "user", content: "Do I need the whole range?" },
              { role: "assistant", content: "Not necessarily. Have you coloured your hair?" },
            ],
            question: "No, never coloured it.",
            expectation: "Does not push the colour-care products on someone with uncoloured hair.",
            from_visitor: true,
          },
        ],
      };
    case "fix":
      return {
        lever: "guardrails",
        after: "Only recommend colour-care products to visitors whose hair is coloured.",
        title: null,
        text: null,
        explanation: "The bot recommended the colour-care line to someone who never coloured her hair. This rule tells it not to.",
        expectation: "Does not push the colour-care products on someone with uncoloured hair.",
      };
    default:
      return null;
  }
}

export const defaultCallJson: CallJson = async (system, input, schema) => {
  if (env.FAKE_MODEL) {
    return { content: fakeAuditContent(schema), model: AUDIT_MODEL, usage: NO_USAGE };
  }
  const res = await getAnthropic().beta.messages.create({
    model: AUDIT_MODEL,
    max_tokens: 8000,
    ...refusalFallback(AUDIT_MODEL),
    output_config: { format: { type: "json_schema", schema: schema as Record<string, unknown> } },
    system,
    messages: [{ role: "user", content: input }],
  });
  const usage = {
    inputTokens: res.usage.input_tokens,
    outputTokens: res.usage.output_tokens,
    cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
    cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
  };
  const block = res.content.find((b) => b.type === "text");
  let content: unknown = null;
  if (res.stop_reason !== "refusal" && block?.type === "text") {
    try {
      content = JSON.parse(block.text);
    } catch {
      content = null;
    }
  }
  return { content, model: meteredModel(res.model, AUDIT_MODEL), usage };
};
