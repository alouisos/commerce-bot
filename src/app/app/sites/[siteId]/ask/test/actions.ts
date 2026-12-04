"use server";

import { notFound } from "next/navigation";
import { z } from "zod";
import { requireSiteAccess } from "@/lib/access";
import { testChat, type TestSource } from "@/lib/chat/test-chat";
import { isSourceWeight } from "@/lib/chat/sources";
import { NotFoundError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import type { WidgetImage } from "@/shared/widget-protocol";

export type TestMessage = {
  role: "user" | "assistant";
  content: string;
  images?: WidgetImage[];
  sources?: TestSource[];
  /** The answer sources this reply was written with. */
  sourceWeight?: number;
};
/** The thread lives only in the page's state; it comes back with each message. Nothing is saved. */
export type TestChatState = { messages: TestMessage[]; error?: string; draft?: string };

const MAX_MESSAGES = 40;
const threadSchema = z.array(
  z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().max(20_000),
    images: z.array(z.object({ id: z.string().max(100), url: z.string().max(2000), caption: z.string().max(1000) })).max(10).optional(),
    sources: z
      .array(
        z.object({
          title: z.string().max(1000),
          url: z.string().max(2000).nullable(),
          origin: z.enum(["knowledge", "website"]),
          score: z.number(),
          relative: z.number(),
        }),
      )
      .max(20)
      .optional(),
    sourceWeight: z.number().int().min(-2).max(2).optional(),
  }),
);

/** Sends one test message to the site's assistant and appends its reply to the thread. */
export async function testChatAction(siteId: string, prev: TestChatState, formData: FormData): Promise<TestChatState> {
  const user = await requireUser();
  let site;
  try {
    site = await requireSiteAccess(user.id, siteId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  const message = String(formData.get("message") ?? "").trim();
  const pageId = String(formData.get("pageId") ?? "") || null;
  const rawWeight = String(formData.get("sourceWeight") ?? "");
  const sourceWeight = rawWeight === "" ? null : Number(rawWeight);
  // The previous state comes from the browser: only a well-formed thread is kept, and only its text goes to the model.
  const parsed = threadSchema.safeParse(Array.isArray(prev?.messages) ? prev.messages.slice(-MAX_MESSAGES) : []);
  const thread: TestMessage[] = parsed.success ? parsed.data : [];
  const history = thread.map((m) => ({ role: m.role, content: m.content }));

  if (sourceWeight !== null && !isSourceWeight(sourceWeight)) {
    return { messages: thread, error: "Choose one of the answer sources.", draft: message };
  }
  let out;
  try {
    out = await testChat({ siteId: site.id, userId: user.id, message, history, pageId, sourceWeight });
  } catch (err) {
    console.error("test chat error", { siteId: site.id }, err);
    return { messages: thread, error: "Something went wrong. Try again in a moment.", draft: message };
  }
  if ("error" in out) return { messages: thread, error: out.error, draft: message };
  return {
    messages: [
      ...thread,
      { role: "user", content: message },
      { role: "assistant", content: out.answer, images: out.images, sources: out.sources, sourceWeight: out.sourceWeight },
    ],
  };
}
