"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import { requireSiteAccess } from "@/lib/access";
import { isModelChoice } from "@/lib/ai/models";
import { testChat, type TestReply, type TestSource } from "@/lib/chat/test-chat";
import { isSourceWeight } from "@/lib/chat/sources";
import { isAnswerStyle, type AnswerStyle } from "@/lib/chat/style";
import { NotFoundError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import type { WidgetImage } from "@/shared/widget-protocol";

/** One message of the thread the page keeps. Nothing is saved on the server. */
export type TestMessage = {
  role: "user" | "assistant";
  content: string;
  /** Questions a visitor would see as buttons under this reply. */
  followUps?: string[];
  images?: WidgetImage[];
  sources?: TestSource[];
  /** The page the visitor was pretended to be on, as the model got it. */
  page?: TestReply["page"];
  /** The answer sources this reply was written with. */
  sourceWeight?: number;
  /** The answer style this reply was written in. */
  answerStyle?: AnswerStyle;
  /** The model that wrote this reply, and what the reply cost (micro-USD). */
  model?: string;
  costMicros?: number;
};

/**
 * What the page sends: the earlier turns as text only (never their sources or passages, which stay in the
 * browser), the new message and the test options.
 */
export type TestChatInput = {
  message: string;
  history: { role: "user" | "assistant"; content: string }[];
  pageId?: string | null;
  sourceWeight?: number | null;
  answerStyle?: string | null;
  model?: string | null;
};
export type TestChatResult = { reply: TestMessage } | { error: string };

const MAX_MESSAGES = 40;
// z.object drops any other key, so only role and content are kept even if more is sent.
const historySchema = z
  .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) }))
  .max(MAX_MESSAGES);

/** Sends one test message to the site's assistant and returns its reply; the page appends it to its thread. */
export async function testChatAction(siteId: string, input: TestChatInput): Promise<TestChatResult> {
  const user = await requireUser();
  let site;
  try {
    site = await requireSiteAccess(user.id, siteId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const message = String(input?.message ?? "").trim();
  const pageId = typeof input?.pageId === "string" && input.pageId !== "" ? input.pageId : null;
  const sourceWeight = input?.sourceWeight ?? null;
  if (sourceWeight !== null && !isSourceWeight(sourceWeight)) return { error: "Choose one of the answer sources." };
  const answerStyle = input?.answerStyle ?? null;
  if (answerStyle !== null && !isAnswerStyle(answerStyle)) return { error: "Choose one of the answer styles." };
  const model = input?.model ?? null;
  if (model !== null && !isModelChoice(model)) return { error: "Choose one of the models." };
  // From the browser: a malformed history is dropped rather than trusted.
  const parsed = historySchema.safeParse(Array.isArray(input?.history) ? input.history.slice(-MAX_MESSAGES) : []);
  const history = parsed.success ? parsed.data : [];

  let out;
  try {
    out = await testChat({ siteId: site.id, userId: user.id, message, history, pageId, sourceWeight, answerStyle, model });
  } catch (err) {
    console.error("test chat error", { siteId: site.id }, err);
    return { error: "Something went wrong. Try again in a moment." };
  }
  if ("error" in out) return { error: out.error };
  return {
    reply: {
      role: "assistant",
      content: out.answer,
      followUps: out.followUps,
      images: out.images,
      sources: out.sources,
      page: out.page,
      sourceWeight: out.sourceWeight,
      answerStyle: out.answerStyle,
      model: out.model,
      costMicros: out.costMicros,
    },
  };
}
