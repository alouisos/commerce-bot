// One assistant reply: knowledge search, prompt, model, image markers. Shared by the live widget chat and the
// owner's test chat, so what the owner tries is what visitors get.
import type { Site } from "@/db/schema";
import { chosenModel } from "@/lib/ai/models";
import type { TokenUsage } from "@/lib/ai/pricing";
import { env } from "@/lib/env";
import { searchKnowledge, type KnowledgeHit } from "@/lib/kb/search";
import { appBaseUrl } from "@/lib/widget/config";
import type { PageContext, WidgetImage } from "@/shared/widget-protocol";
import { createFollowUpFilter, FOLLOW_UP_REMINDER, splitFollowUps } from "./follow-ups";
import { createMarkerFilter, extractImageMarkers } from "./images";
import { streamModelReply, type ModelRequest } from "./model";
import { buildContext, buildSystemPrompt, type VisitContext } from "./prompt";
import { toSourceWeight, type SourceWeight } from "./sources";
import { toAnswerStyle, type AnswerStyle } from "./style";

export const SEARCH_K = 6;
/** Knowledge entries for a reply later in a conversation, read by two queries: room for both. */
export const SEARCH_K_IN_CONVERSATION = 8;
/** Earlier visitor messages that go into the conversation query, and at most this many characters of them. */
export const SEARCH_CONTEXT_MESSAGES = 2;
export const SEARCH_CONTEXT_MAX_CHARS = 600;

/**
 * What to search the knowledge for. The latest message alone (with the page title) finds what a standalone
 * question is about. A follow-up ("I don't have coloured hair", "and for dry hair?") says little on its own,
 * and a search for it finds the very thing it rules out, so later in a conversation a second query adds the
 * visitor's previous messages: it finds what they were asking about in the first place.
 */
export function searchQueries(message: string, pageTitle: string, history: ModelRequest["history"]): string[] {
  const latest = `${message} ${pageTitle}`.trim();
  const earlier = history
    .filter((m) => m.role === "user")
    .slice(-SEARCH_CONTEXT_MESSAGES)
    .map((m) => m.content.trim())
    .filter(Boolean)
    .join("\n");
  if (!earlier) return [latest];
  return [latest, `${earlier.slice(-SEARCH_CONTEXT_MAX_CHARS)}\n${latest}`];
}

export type AnswerSite = Pick<
  Site,
  "id" | "publicKey" | "name" | "botName" | "guardrails" | "personality" | "personalityNotes" | "sourceWeight" | "answerStyle" | "chatModel"
>;

export type AnswerRequest = {
  message: string;
  page: PageContext;
  history: ModelRequest["history"];
  visit?: VisitContext;
  /** Overrides the site's answer sources for this reply only (the owner's test chat). */
  sourceWeight?: SourceWeight;
  /** Overrides the site's answer style for this reply only (the owner's test chat). */
  answerStyle?: AnswerStyle;
  /** Overrides the site's chat model for this reply only (the owner's test chat). */
  model?: string;
};

export type Answer = {
  /** The reply without image markers or follow-up questions. */
  text: string;
  /** Questions the visitor might ask next, shown as buttons under the reply (may be empty). */
  followUps: string[];
  imageIds: string[];
  images: WidgetImage[];
  hits: KnowledgeHit[];
  model: string;
  usage: TokenUsage;
};

/** The images the model may show, as listed under IMAGES: each image hit with its caption (or title). */
export function imageEntries(hits: KnowledgeHit[]): { id: string; caption: string }[] {
  return hits.filter((h) => h.kind === "image").map((h) => ({ id: h.sourceId, caption: h.caption ?? h.title }));
}

/**
 * Searches the site's knowledge, asks the model and streams the visible text to `onDelta` (image markers
 * held back). Throws when the model fails; the caller decides on a fallback and records usage.
 */
export async function generateAnswer(
  site: AnswerSite,
  req: AnswerRequest,
  onDelta: (text: string) => void = () => {},
): Promise<Answer> {
  const weight = req.sourceWeight ?? toSourceWeight(site.sourceWeight);
  const queries = searchQueries(req.message, req.page.title, req.history);
  const k = queries.length > 1 ? SEARCH_K_IN_CONVERSATION : SEARCH_K;
  const hits = await searchKnowledge(site.id, queries, k, undefined, { weight });
  const imageHits = imageEntries(hits);
  const reply = streamModelReply({
    system: buildSystemPrompt({ ...site, sourceWeight: weight, answerStyle: req.answerStyle ?? toAnswerStyle(site.answerStyle) }),
    history: req.history,
    message: req.message,
    context: `${buildContext(req.page, hits, imageHits, req.visit)}\n\n${FOLLOW_UP_REMINDER}`,
    model: req.model ?? chosenModel(site.chatModel, env.CHAT_MODEL),
  });
  reply.done.catch(() => {});
  // The follow-up block is cut off first, then image markers are held back from what is left.
  const nextFilter = createFollowUpFilter();
  const filter = createMarkerFilter();
  for await (const chunk of reply.textStream) {
    const text = filter.push(nextFilter.push(chunk));
    if (text) onDelta(text);
  }
  const tail = filter.push(nextFilter.flush()) + filter.flush();
  if (tail) onDelta(tail);
  const result = await reply.done;

  const { text: body, followUps } = splitFollowUps(result.text);
  const { text, imageIds } = extractImageMarkers(body, new Set(imageHits.map((i) => i.id)));
  const captions = new Map(imageHits.map((i) => [i.id, i.caption]));
  const key = encodeURIComponent(site.publicKey);
  const images: WidgetImage[] = imageIds.map((id) => ({
    id,
    url: `${appBaseUrl()}/api/widget/image/${id}?key=${key}`,
    caption: captions.get(id) ?? "",
  }));
  return { text, followUps, imageIds, images, hits, model: result.model, usage: result.usage };
}
