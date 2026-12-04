export type TokenUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };

// USD per million tokens == micro-USD per token (platform.claude.com/docs/en/about-claude/pricing; cache
// writes are the 5-minute ones, the only kind we use).
const PRICING = {
  "claude-opus-5-5": { input: 4.0, output: 20.0, cacheRead: 0.2, cacheWrite: 5.0 },
  "claude-sonnet-5-5": { input: 2.0, output: 10.0, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
} as const satisfies Record<string, Price>;

/**
 * Claude Haiku 5.5 bills a request whose prompt (input, cache reads and cache writes together) is over
 * 100,000 tokens at five times these rates, output included. The other models price the whole window alike.
 */
const LONG_PROMPT: Partial<Record<keyof typeof PRICING, { over: number; factor: number }>> = {
  "claude-haiku-5-5": { over: 100_000, factor: 5 },
};

export type PricedModel = keyof typeof PRICING;

/** Model ids we can meter; CHAT_MODEL must be one of these. */
export const PRICED_MODELS = Object.keys(PRICING) as [PricedModel, ...PricedModel[]];

export function isPricedModel(model: string | undefined | null): model is PricedModel {
  return !!model && Object.prototype.hasOwnProperty.call(PRICING, model);
}

/** The model to record usage under: the one that answered when we can price it, else the configured one. */
export function meteredModel(responseModel: string | undefined | null, configured: string): string {
  return isPricedModel(responseModel) ? responseModel : configured;
}

export function costMicros(model: string, usage: TokenUsage): number {
  if (!isPricedModel(model)) throw new Error(`Unknown model for pricing: ${model}`);
  const p: Price = PRICING[model];
  const long = LONG_PROMPT[model];
  const prompt = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  const factor = long && prompt > long.over ? long.factor : 1;
  return Math.round(
    factor *
      (usage.inputTokens * p.input +
        usage.outputTokens * p.output +
        usage.cacheReadTokens * p.cacheRead +
        usage.cacheWriteTokens * p.cacheWrite),
  );
}
