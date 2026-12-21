// The owner's test chat: the site's assistant exactly as a visitor gets it (same prompt, personality, guardrails,
// knowledge search and images, through generateAnswer), with nothing saved. No conversation, message, contact,
// lead or suggestion rows and no conversation quota; only the AI cost is metered, to the owner AI budget.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, kbChunks, kbSources, sites } from "@/db/schema";
import { chosenModel, isModelChoice } from "@/lib/ai/models";
import { costMicros } from "@/lib/ai/pricing";
import { normalizeUrl } from "@/lib/crawl/discover";
import { env } from "@/lib/env";
import { ownerAiBlocked, recordModelUsage } from "@/lib/usage/meter";
import { hit } from "@/lib/usage/rate-limit";
import { isUuid } from "@/lib/widget/conversation";
import { LIMITS, type PageContext, type WidgetImage } from "@/shared/widget-protocol";
import { generateAnswer, imageEntries, type AnswerSite } from "./answer";
import { ModelEmptyReplyError } from "./model";
import { pageSection } from "./prompt";
import { isWebsitePage, toSourceWeight, type SourceWeight } from "./sources";
import { toAnswerStyle, type AnswerStyle } from "./style";

export type TestTurn = { role: "user" | "assistant"; content: string };
/** Text the model was given, as it was given; cut at PASSAGE_MAX characters (then `truncated`). */
export type TestPassage = { passage: string; truncated: boolean };
export type TestSource = TestPassage & {
  title: string;
  url: string | null;
  /** Where the source comes from: the owner's knowledge base or a crawled page of the website. */
  origin: "knowledge" | "website";
  /** Cosine similarity to the question. */
  score: number;
  /** The score as a share of the best source's (1 for the best). */
  relative: number;
  /** An image: the caption the model saw for it under IMAGES. */
  imageCaption?: string;
};
export type TestReply = {
  answer: string;
  /** The follow-up questions a visitor would see as buttons under this reply. */
  followUps: string[];
  images: WidgetImage[];
  sources: TestSource[];
  /** The PAGE section: the page the visitor was pretended to be on, as the model got it. */
  page: TestPassage & { title: string; url: string };
  sourceWeight: SourceWeight;
  answerStyle: AnswerStyle;
  /** The model that answered. */
  model: string;
  /** What this reply cost, in micro-USD. */
  costMicros: number;
};

/** Same as the live chat's history. */
const HISTORY_TURNS = 20;
const PER_HOUR = 60;
const PAGE_LIST_MAX = 500;
/**
 * Passages go back to the page with each reply. Knowledge chunks are at most 3,200 characters and page text
 * 4,000, so this cuts only an unusually long PAGE section.
 */
export const PASSAGE_MAX = 5_000;

function passage(text: string): TestPassage {
  return text.length > PASSAGE_MAX ? { passage: text.slice(0, PASSAGE_MAX), truncated: true } : { passage: text, truncated: false };
}

export const TEST_CHAT_ERRORS = {
  empty: "Type a message.",
  long: `Keep your message under ${LIMITS.messageMaxChars.toLocaleString("en")} characters.`,
  blocked: "Testing is paused until next month: this month's owner AI budget is used up.",
  rate: "Too many test messages. Try again in a few minutes.",
  page: "That page isn't one of your website's crawled pages any more. Pick another.",
  failed: "The assistant couldn't reply. A visitor would see your fallback message instead. Try again in a moment.",
} as const;

/** The site's crawled pages the owner can pretend the visitor is on, by address. */
export async function testChatPages(siteId: string): Promise<{ id: string; title: string; url: string }[]> {
  const rows = await db
    .select({ id: kbSources.id, title: kbSources.title, url: kbSources.url })
    .from(kbSources)
    .where(and(eq(kbSources.siteId, siteId), eq(kbSources.kind, "page"), eq(kbSources.status, "ready"), eq(kbSources.excluded, false)))
    .orderBy(asc(kbSources.url))
    .limit(PAGE_LIST_MAX);
  return rows.flatMap((r) => (r.url ? [{ id: r.id, title: r.title, url: r.url }] : []));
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
async function testPage(site: { id: string; name: string; baseUrl: string }, pageId: string | null): Promise<PageContext | null> {
  if (pageId) return isUuid(pageId) ? crawledPageContext(site.id, { id: pageId }) : null;
  const home = normalizeUrl(new URL(site.baseUrl).origin + "/");
  const crawled = home ? await crawledPageContext(site.id, { url: home }) : null;
  return (
    crawled ?? { url: site.baseUrl, title: site.name, lang: null, headings: [], visibleText: "", product: null, kind: "home" }
  );
}

/** Earlier turns, alternating and starting with the owner, as the live chat keeps them. */
function cleanHistory(history: TestTurn[]): TestTurn[] {
  const out: TestTurn[] = [];
  for (const t of history.slice(-HISTORY_TURNS)) {
    const content = t.content.trim().slice(0, 20_000);
    if (!content) continue;
    if (out.length === 0 && t.role !== "user") continue;
    if (out.at(-1)?.role === t.role) out[out.length - 1] = { role: t.role, content };
    else out.push({ role: t.role, content });
  }
  return out;
}

/**
 * One test message to the site's assistant. `sourceWeight`, `answerStyle` and `model` try other answer
 * sources, another answer style or another model for this reply without changing the settings; `pageId` is a
 * crawled page the visitor is pretended to be on.
 */
export async function testChat(
  input: {
    siteId: string;
    userId: string;
    message: string;
    history: TestTurn[];
    pageId?: string | null;
    sourceWeight?: number | null;
    answerStyle?: AnswerStyle | null;
    /** One of MODEL_CHOICES; anything else is the site's chat model. */
    model?: string | null;
  },
  opts: { now?: Date } = {},
): Promise<TestReply | { error: string }> {
  const now = opts.now ?? new Date();
  const message = input.message.trim();
  if (!message) return { error: TEST_CHAT_ERRORS.empty };
  if (message.length > LIMITS.messageMaxChars) return { error: TEST_CHAT_ERRORS.long };

  const [row] = await db
    .select({ site: sites, account: accounts })
    .from(sites)
    .innerJoin(accounts, eq(accounts.id, sites.accountId))
    .where(eq(sites.id, input.siteId))
    .limit(1);
  if (!row) throw new Error(`Unknown site ${input.siteId}`);
  const { site, account } = row;

  if (await ownerAiBlocked(account, now)) return { error: TEST_CHAT_ERRORS.blocked };
  if (!(await hit(`testchat:user:${input.userId}`, PER_HOUR, 60 * 60, now))) return { error: TEST_CHAT_ERRORS.rate };

  const page = await testPage(site, input.pageId ?? null);
  if (!page) return { error: TEST_CHAT_ERRORS.page };
  const sourceWeight =
    input.sourceWeight === null || input.sourceWeight === undefined ? toSourceWeight(site.sourceWeight) : toSourceWeight(input.sourceWeight);
  const answerStyle = toAnswerStyle(input.answerStyle ?? site.answerStyle);
  const model = chosenModel(isModelChoice(input.model) ? input.model : site.chatModel, env.CHAT_MODEL);

  let answer;
  try {
    answer = await generateAnswer(site satisfies AnswerSite, {
      message,
      page,
      history: cleanHistory(input.history),
      visit: { summary: null, startedFrom: null },
      sourceWeight,
      answerStyle,
      model,
    });
  } catch (err) {
    console.error("test chat model error", { siteId: site.id }, err);
    // A reply that spent the output limit before writing anything still cost its tokens.
    if (err instanceof ModelEmptyReplyError) {
      await recordModelUsage({ accountId: account.id, siteId: site.id, kind: "test_chat", model: err.model, usage: err.usage, now }).catch(
        (meterErr: unknown) => console.error("test chat usage not recorded", { siteId: site.id }, meterErr),
      );
    }
    return { error: TEST_CHAT_ERRORS.failed };
  }
  await recordModelUsage({ accountId: account.id, siteId: site.id, kind: "test_chat", model: answer.model, usage: answer.usage, now });
  if (answer.searchUsage) await recordModelUsage({ accountId: account.id, siteId: site.id, kind: "test_chat", ...answer.searchUsage, now });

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
    answer: answer.text,
    followUps: answer.followUps,
    images: answer.images,
    sources,
    page: { title: page.title, url: page.url, ...passage(pageSection(page)) },
    sourceWeight,
    answerStyle,
    model: answer.model,
    costMicros: costMicros(answer.model, answer.usage),
  };
}
