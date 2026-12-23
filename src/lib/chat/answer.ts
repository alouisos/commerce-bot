// One assistant reply: knowledge search, prompt, model, image markers. Shared by the live widget chat and the
// owner's test chat, so what the owner tries is what visitors get.
import type { Site } from "@/db/schema";
import { chosenModel } from "@/lib/ai/models";
import type { TokenUsage } from "@/lib/ai/pricing";
import { env } from "@/lib/env";
import { productCatalogue } from "@/lib/kb/catalogue";
import { READ_K, READ_KNOWLEDGE, searchKnowledge, type KnowledgeHit } from "@/lib/kb/search";
import { appBaseUrl } from "@/lib/widget/config";
import type { PageContext, WidgetImage } from "@/shared/widget-protocol";
import { createFollowUpFilter, FOLLOW_UP_REMINDER, splitFollowUps } from "./follow-ups";
import { createMarkerFilter, extractImageMarkers } from "./images";
import { streamModelReply, type ModelRequest } from "./model";
import { buildContext, buildSystemPrompt, type VisitContext } from "./prompt";
import { rewriteQuery } from "./rewrite";
import { toSourceWeight, type SourceWeight } from "./sources";
import { toAnswerStyle, type AnswerStyle } from "./style";
import type { Personality } from "./personality";


const QUERY_EARLIER_MESSAGES = 2;
const QUERY_EARLIER_CHARS = 300;
const QUERY_REPLY_TAIL_CHARS = 200;

/**
 * What the knowledge search looks for: the new message and the page's title, after what it follows from:
 * the visitor's last messages and the end of the reply they are answering (usually the bot's question).
 * Without those, "yes" or "I've never dyed it" finds nothing about what the conversation is on.
 */
export function searchQuery(message: string, history: ModelRequest["history"], pageTitle: string): string {
  const earlier = history
    .filter((h) => h.role === "user")
    .slice(-QUERY_EARLIER_MESSAGES)
    .map((h) => h.content.trim().slice(0, QUERY_EARLIER_CHARS));
  const last = history.at(-1);
  const replyTail =
    last?.role === "assistant" ? (last.content.trim().split(/\n\s*\n/).at(-1) ?? "").slice(-QUERY_REPLY_TAIL_CHARS) : "";
  return [...earlier, replyTail, `${message} ${pageTitle}`].filter(Boolean).join("\n");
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
  /** Overrides the site's shop rules for this reply only (audits and fix previews). */
  guardrails?: string;
  /** Overrides the site's personality preset for this reply only. */
  personality?: Personality;
  /** Overrides the site's personality notes for this reply only. */
  personalityNotes?: string;
  /** Knowledge-base notes put first in KNOWLEDGE for this reply only (a fix preview); they appear in `hits`. */
  extraPassages?: { title: string; content: string }[];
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
  /** The small model call that put the visitor's message as a search question, when one was made: metered too. */
  searchUsage: { model: string; usage: TokenUsage } | null;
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
  const query = searchQuery(req.message, req.history, req.page.title);
  // Pages and products of the site version the visitor is on.
  const language = req.page.lang;
  // Mid-conversation the passages are judged against the message put as a standalone question; it is
  // written while the search reads its candidates.
  const rewrite = rewriteQuery(req.message, req.history);
  const [found, catalogue, rewritten] = await Promise.all([
    searchKnowledge(site.id, query, READ_K, undefined, {
      ...READ_KNOWLEDGE,
      weight,
      language,
      rerankQuery: rewrite.then((r) => r?.query ?? null),
    }),
    productCatalogue(site.id, language),
    rewrite,
  ]);
  const extra: KnowledgeHit[] = (req.extraPassages ?? []).map((p, i) => ({
    sourceId: `extra-passage-${i}`,
    kind: "text",
    title: p.title,
    caption: null,
    url: null,
    content: p.content,
    score: 1,
  }));
  const hits = [...extra, ...found];
  const imageHits = imageEntries(hits);
  const reply = streamModelReply({
    system: buildSystemPrompt(
      {
        ...site,
        sourceWeight: weight,
        answerStyle: req.answerStyle ?? toAnswerStyle(site.answerStyle),
        guardrails: req.guardrails ?? site.guardrails,
        personality: req.personality ?? site.personality,
        personalityNotes: req.personalityNotes ?? site.personalityNotes,
      },
      catalogue,
    ),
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
  return {
    text,
    followUps,
    imageIds,
    images,
    hits,
    model: result.model,
    usage: result.usage,
    searchUsage: rewritten && { model: rewritten.model, usage: rewritten.usage },
  };
}
