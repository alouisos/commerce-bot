import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { db } from "@/db/client";
import { accounts } from "@/db/schema";
import { chosenModel, MODEL_OPTIONS, modelLabel } from "@/lib/ai/models";
import { env } from "@/lib/env";
import { SOURCE_WEIGHT_OPTIONS, sourceWeightLabel, toSourceWeight } from "@/lib/chat/sources";
import { ANSWER_STYLE_OPTIONS, answerStyleLabel, toAnswerStyle } from "@/lib/chat/style";
import { TEST_CHAT_ERRORS, testChatPages } from "@/lib/chat/test-chat";
import { ownerAiBlocked } from "@/lib/usage/meter";
import { LIMITS } from "@/shared/widget-protocol";
import { loadSite } from "../../load-site";
import { AskTabs } from "../ask-tabs";
import { TestChat } from "./test-chat";

export default async function TestAssistantPage({ params }: PageProps<"/app/sites/[siteId]/ask/test">) {
  const { siteId } = await params;
  // requireUser + requireSiteAccess (404 otherwise), checked here and not only in the layout.
  const site = await loadSite(siteId);
  if (site.purpose === "booking") redirect(`/app/sites/${site.id}/bookings`);
  const [account] = await db.select().from(accounts).where(eq(accounts.id, site.accountId)).limit(1);
  const blocked = account ? await ownerAiBlocked(account) : false;
  const pages = await testChatPages(site.id);
  const weight = toSourceWeight(site.sourceWeight);
  const style = toAnswerStyle(site.answerStyle);
  const model = chosenModel(site.chatModel, env.CHAT_MODEL);

  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-2xl">Ask</h2>
      <AskTabs siteId={site.id} current="test" />
      <h3 className="sr-only">Test the assistant</h3>
      <p className="max-w-[72ch] text-sm text-ink-muted">
        Chat with {site.botName} exactly as a visitor would: the same knowledge, personality and guardrails. Nothing is
        saved or counted as a conversation, and the thread clears when you leave this page. Replies use your owner AI
        budget. Answer sources: <strong>{sourceWeightLabel(weight)}</strong>; answer style:{" "}
        <strong>{answerStyleLabel(style)}</strong>; model: <strong>{modelLabel(model)}</strong> (<Link href={`/app/sites/${site.id}/settings#widget`}>change in Settings</Link>
        ).
      </p>
      {blocked && (
        <p role="status" className="notice notice-warn text-sm">
          {TEST_CHAT_ERRORS.blocked}
        </p>
      )}
      <TestChat
        siteId={site.id}
        botName={site.botName}
        pages={pages}
        weights={SOURCE_WEIGHT_OPTIONS.map((o) => ({ value: o.value, label: sourceWeightLabel(o.value) }))}
        siteWeight={weight}
        styles={ANSWER_STYLE_OPTIONS.map((o) => ({ value: o.value, label: answerStyleLabel(o.value) }))}
        siteStyle={style}
        models={MODEL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
        siteModel={model}
        messageMax={LIMITS.messageMaxChars}
        disabled={blocked}
      />
    </div>
  );
}
