// The owner's test chat: the site's assistant exactly as a visitor gets it (same prompt, personality, guardrails,
// knowledge search and images, through generateAnswer), with nothing saved. No conversation, message, contact,
// lead or suggestion rows and no conversation quota; only the AI cost is metered, to the owner AI budget.
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { accounts, kbSources, sites } from "@/db/schema";
import { isModelChoice } from "@/lib/ai/models";
import { costMicros } from "@/lib/ai/pricing";
import { ownerAiBlocked, recordModelUsage } from "@/lib/usage/meter";
import { hit } from "@/lib/usage/rate-limit";
import { LIMITS, type WidgetImage } from "@/shared/widget-protocol";
import { answerAsVisitor, PASSAGE_MAX } from "./answer-as-visitor";
import { ModelEmptyReplyError } from "./model";
import { toSourceWeight, type SourceWeight } from "./sources";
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

const PER_HOUR = 60;
const PAGE_LIST_MAX = 500;
export { PASSAGE_MAX };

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

  const sourceWeight =
    input.sourceWeight === null || input.sourceWeight === undefined ? undefined : toSourceWeight(input.sourceWeight);

  let answered;
  try {
    answered = await answerAsVisitor(site, {
      message,
      history: input.history,
      pageId: input.pageId ?? null,
      overrides: {
        ...(sourceWeight === undefined ? {} : { sourceWeight }),
        ...(input.answerStyle ? { answerStyle: toAnswerStyle(input.answerStyle) } : {}),
        ...(isModelChoice(input.model) ? { chatModel: input.model } : {}),
      },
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
  if ("error" in answered) return { error: TEST_CHAT_ERRORS.page };
  const { reply, usage, searchUsage } = answered;
  await recordModelUsage({ accountId: account.id, siteId: site.id, kind: "test_chat", model: reply.model, usage, now });
  if (searchUsage) await recordModelUsage({ accountId: account.id, siteId: site.id, kind: "test_chat", ...searchUsage, now });
  return { ...reply, costMicros: costMicros(reply.model, usage) };
}
