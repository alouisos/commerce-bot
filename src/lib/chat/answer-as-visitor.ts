// The visitor answer path, shared by the owner's test chat, answer audits and fix previews: the page the
// visitor is pretended to be on, the history as the live chat keeps it, generateAnswer, and the sources as
// the model was given them. Any lever can be overridden for one answer without touching the site's settings.
// It meters nothing; callers record the usage it returns.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { kbChunks, kbSources, type Site } from "@/db/schema";
import { chosenModel } from "@/lib/ai/models";
import type { TokenUsage } from "@/lib/ai/pricing";
import type { LeverSnapshot, AuditTurn } from "@/lib/audit/types";
import { normalizeUrl } from "@/lib/crawl/discover";
import { env } from "@/lib/env";
import { isUuid } from "@/lib/widget/conversation";
import { LIMITS, type PageContext } from "@/shared/widget-protocol";
import { generateAnswer, imageEntries, type AnswerSite } from "./answer";
import { pageSection } from "./prompt";
import { isWebsitePage, toSourceWeight } from "./sources";
import { toAnswerStyle } from "./style";
import type { TestPassage, TestReply, TestSource } from "./test-chat";

/** Same as the live chat's history. */
const HISTORY_TURNS = 20;
/**
 * Passages go back to the page with each reply. Knowledge chunks are at most 3,200 characters and page text
 * 4,000, so this cuts only an unusually long PAGE section.
 */
export const PASSAGE_MAX = 5_000;

function passage(text: string): TestPassage {
  return text.length > PASSAGE_MAX ? { passage: text.slice(0, PASSAGE_MAX), truncated: true } : { passage: text, truncated: false };
}

/** A crawled page as the widget would describe it: its address, title and (from the crawl) its text. */
async function crawledPageContext(siteId: string, where: { id: string } | { url: string }): Promise<PageContext | null> {
  const [source] = await db
    .select({ id: kbSources.id, url: kbSources.url, title: kbSources.title })
    .from(kbSources)
    .where(
      and(
        eq(kbSources.siteId, siteId),
        eq(kbSources.kind, "page"),
        eq(kbSources.status, "ready"),
        eq(kbSources.excluded, false),
        "id" in where ? eq(kbSources.id, where.id) : eq(kbSources.url, where.url),
      ),
    )
    .limit(1);
  if (!source?.url) return null;
  const chunks = await db
    .select({ content: kbChunks.content })
    .from(kbChunks)
    .where(eq(kbChunks.sourceId, source.id))
    .orderBy(asc(kbChunks.ordinal));
  return {
    url: source.url,
    title: source.title,
    lang: null,
    headings: [],
    visibleText: chunks.map((c) => c.content).join("\n\n").slice(0, LIMITS.visibleTextMaxChars),
    product: null,
    kind: "url" in where ? "home" : "other",
  };
}

/** The page the visitor is pretended to be on: the chosen crawled page, else the home page. */
export async function testPage(site: { id: string; name: string; baseUrl: string }, pageId: string | null): Promise<PageContext | null> {
  if (pageId) return isUuid(pageId) ? crawledPageContext(site.id, { id: pageId }) : null;
  const home = normalizeUrl(new URL(site.baseUrl).origin + "/");
  const crawled = home ? await crawledPageContext(site.id, { url: home }) : null;
  return (
    crawled ?? { url: site.baseUrl, title: site.name, lang: null, headings: [], visibleText: "", product: null, kind: "home" }
  );
}

/** Earlier turns, alternating and starting with the owner, as the live chat keeps them. */
function cleanHistory(history: AuditTurn[]): AuditTurn[] {
  const out: AuditTurn[] = [];
  for (const t of history.slice(-HISTORY_TURNS)) {
    const content = t.content.trim().slice(0, 20_000);
    if (!content) continue;
    if (out.length === 0 && t.role !== "user") continue;
    if (out.at(-1)?.role === t.role) out[out.length - 1] = { role: t.role, content };
    else out.push({ role: t.role, content });
  }
  return out;
}

/** The levers the site is answering with now (the model resolved the way the live chat resolves it). */
export function snapshotLevers(site: Site): LeverSnapshot {
  return {
    answerStyle: toAnswerStyle(site.answerStyle),
    personality: site.personality,
    personalityNotes: site.personalityNotes,
    guardrails: site.guardrails,
    chatModel: chosenModel(site.chatModel, env.CHAT_MODEL),
    sourceWeight: toSourceWeight(site.sourceWeight),
  };
}

export type VisitorAnswerInput = {
  message: string;
  history: AuditTurn[];
  pageId: string | null;
  /** What a pageId that no longer resolves does: fall back to the home page, or return `{ error: "page" }`. */
  missingPage?: "home" | "error";
  overrides?: Partial<LeverSnapshot> & { extraPassages?: { title: string; content: string }[] };
};

export type VisitorReply = Omit<TestReply, "costMicros">;

/** One answer as a visitor would get it, with the given levers; throws when the model fails, as generateAnswer does. */
export async function answerAsVisitor(
  site: Site,
  input: VisitorAnswerInput,
): Promise<
  | { reply: VisitorReply; usage: TokenUsage; searchUsage: { model: string; usage: TokenUsage } | null }
  | { error: "page" }
> {
  const o = input.overrides ?? {};
  let page = await testPage(site, input.pageId);
  if (!page && input.missingPage === "home") page = await testPage(site, null);
  if (!page) return { error: "page" };
  const sourceWeight = toSourceWeight(o.sourceWeight ?? site.sourceWeight);
  const answerStyle = toAnswerStyle(o.answerStyle ?? site.answerStyle);

  const answer = await generateAnswer(site satisfies AnswerSite, {
    message: input.message,
    page,
    history: cleanHistory(input.history),
    visit: { summary: null, startedFrom: null },
    sourceWeight,
    answerStyle,
    model: chosenModel(o.chatModel ?? site.chatModel, env.CHAT_MODEL),
    guardrails: o.guardrails,
    personality: o.personality,
    personalityNotes: o.personalityNotes,
    extraPassages: o.extraPassages,
  });

  // What each source put in front of the model: its KNOWLEDGE text (the hit's content, exactly as passed),
  // and for an image the caption listed under IMAGES. The same hits and helpers built the model's context.
  const best = Math.max(0, ...answer.hits.map((h) => h.score));
  const captions = new Map(imageEntries(answer.hits).map((i) => [i.id, i.caption]));
  const sources: TestSource[] = answer.hits.map((h) => ({
    title: h.title,
    url: h.url,
    origin: isWebsitePage(h.kind) ? "website" : "knowledge",
    score: h.score,
    relative: best > 0 ? h.score / best : 0,
    ...passage(h.content),
    ...(captions.has(h.sourceId) ? { imageCaption: captions.get(h.sourceId) } : {}),
  }));
  return {
    reply: {
      answer: answer.text,
      followUps: answer.followUps,
      images: answer.images,
      sources,
      page: { title: page.title, url: page.url, ...passage(pageSection(page)) },
      sourceWeight,
      answerStyle,
      model: answer.model,
    },
    usage: answer.usage,
    searchUsage: answer.searchUsage,
  };
}
