// Answer sources: how much the chat leans on the shop's own knowledge base versus its crawled website pages.
import type { KnowledgeHit } from "@/lib/kb/search";

/** -2 the knowledge base first … 0 balanced … 2 the website first. Stored on the site as `source_weight`. */
export const SOURCE_WEIGHTS = [-2, -1, 0, 1, 2] as const;
export type SourceWeight = (typeof SOURCE_WEIGHTS)[number];

export const SOURCE_WEIGHT_OPTIONS: { value: SourceWeight; label: string; help: string }[] = [
  { value: -2, label: "Knowledge base first", help: "Your own documents and notes win whenever they cover the question." },
  { value: -1, label: "Knowledge base leaning", help: "Prefers your documents and notes when both fit about as well." },
  { value: 0, label: "Balanced (recommended)", help: "Uses whichever fits the question best, wherever it comes from." },
  { value: 1, label: "Website leaning", help: "Prefers your website's pages when both fit about as well." },
  { value: 2, label: "Website first", help: "Your website's pages win whenever they cover the question." },
];

export function isSourceWeight(n: unknown): n is SourceWeight {
  return typeof n === "number" && (SOURCE_WEIGHTS as readonly number[]).includes(n);
}

/** A stored or requested weight, as one of the five steps; anything else is balanced. */
export function toSourceWeight(n: unknown): SourceWeight {
  return isSourceWeight(n) ? n : 0;
}

export function sourceWeightLabel(w: SourceWeight): string {
  return SOURCE_WEIGHT_OPTIONS.find((o) => o.value === w)!.label.replace(" (recommended)", "");
}

/** Crawled website pages; everything else (documents, text, images) is the owner's knowledge base. */
export function isWebsitePage(kind: KnowledgeHit["kind"]): boolean {
  return kind === "page";
}

export function sourceLabel(kind: KnowledgeHit["kind"]): "Website page" | "Shop knowledge base" {
  return isWebsitePage(kind) ? "Website page" : "Shop knowledge base";
}

/**
 * Similarity added to the favoured side's hits before ranking. Cosine similarities of relevant chunks sit
 * a few hundredths apart, so leaning (0.05) settles near-ties and "first" (0.15) puts the favoured side
 * ahead unless it is clearly less relevant.
 */
export const SOURCE_BIAS: Record<1 | 2, number> = { 1: 0.05, 2: 0.15 };

export function sourceBias(kind: KnowledgeHit["kind"], weight: SourceWeight): number {
  if (weight === 0) return 0;
  const favoursWebsite = weight > 0;
  if (isWebsitePage(kind) !== favoursWebsite) return 0;
  return SOURCE_BIAS[Math.abs(weight) as 1 | 2];
}

const KB = "the shop's knowledge base (entries marked Shop knowledge base)";
const WEB = "the website (entries marked Website page, and the PAGE section)";

/** The system prompt's rule for when the sources disagree; none when balanced. */
export function sourceRule(weight: SourceWeight): string | null {
  switch (weight) {
    case -2:
      return `- When ${KB} and ${WEB} disagree, trust the knowledge base: it overrides the website.`;
    case -1:
      return `- When ${KB} and ${WEB} disagree, prefer the knowledge base, unless the website answers the question more directly.`;
    case 1:
      return `- When ${WEB} and ${KB} disagree, prefer the website, unless the knowledge base answers the question more directly.`;
    case 2:
      return `- When ${WEB} and ${KB} disagree, trust the website: it overrides the knowledge base.`;
    default:
      return null;
  }
}
