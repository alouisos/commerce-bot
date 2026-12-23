import type { PgBoss } from "pg-boss";
import { JOBS, type JobData, type JobName } from "@/lib/jobs";
import { runAudit } from "@/lib/audit/run";
import { crawlSite } from "@/lib/crawl/crawl-site";
import { weeklyRecrawl } from "@/lib/crawl/recrawl";
import { checkAllDmarc } from "@/lib/email/dmarc";
import { emailTick } from "@/lib/email/schedule";
import { generateSiteInsights } from "@/lib/insights/generate";
import { sendDailyInsightEmails } from "@/lib/insights/email";
import { dailyInsights } from "@/lib/insights/schedule";
import { ingestSource } from "@/lib/kb/ingest";
import { applyRetention } from "@/lib/privacy/retention";
import { pollOrders } from "@/lib/buyers/poll";
import { verifyOrder } from "@/lib/sales/verify";
import { sendUsageNotices } from "@/lib/usage/notices";

export type Handlers = Partial<{ [N in JobName]: (data: JobData[N]) => Promise<void> }>;

/** Later tasks add their handler to this map. Importing this module has no side effects. */
export const handlers: Handlers = {
  [JOBS.ingestSource]: ({ sourceId }) => ingestSource(sourceId),
  [JOBS.crawlSite]: async ({ siteId }) => {
    await crawlSite(siteId);
  },
  [JOBS.weeklyRecrawl]: () => weeklyRecrawl(),
  [JOBS.generateInsights]: async ({ siteId, window = "30d" }) => {
    const out = await generateSiteInsights(siteId, { window });
    console.log(`[insights] ${siteId} ${window}: ${out.status === "created" ? "created" : `skipped (${out.reason})`}`);
  },
  [JOBS.dailyInsights]: async () => {
    await dailyInsights();
  },
  [JOBS.dailyInsightsEmail]: async () => {
    const n = await sendDailyInsightEmails();
    if (n) console.log(`[insights-email] sent ${n}`);
  },
  [JOBS.emailTick]: async () => {
    const out = await emailTick();
    if (out.drafted || out.sent || out.skipped) console.log(`[email] drafted ${out.drafted}, sent ${out.sent}, skipped ${out.skipped}`);
  },
  [JOBS.verifyOrder]: async (data) => {
    const out = await verifyOrder(data);
    console.log(`[sales] order ${data.orderId} on ${data.siteId}: ${out}`);
  },
  [JOBS.pollOrders]: async () => {
    const n = await pollOrders();
    if (n) console.log(`[buyers] recorded ${n} new orders`);
  },
  [JOBS.usageNotices]: async () => {
    const n = await sendUsageNotices();
    if (n) console.log(`[notices] sent ${n}`);
  },
  [JOBS.dmarcCheck]: async () => {
    const missing = await checkAllDmarc();
    if (missing) console.log(`[dmarc] ${missing} sending domains without a DMARC record`);
  },
  [JOBS.auditRun]: ({ runId }) => runAudit(runId),
  [JOBS.retention]: async () => {
    const out = await applyRetention();
    console.log(`[retention] deleted ${JSON.stringify(out)}`);
  },
};

export async function registerHandlers(boss: PgBoss, map: Handlers): Promise<void> {
  for (const name of Object.values(JOBS)) {
    const handler = map[name] as ((data: unknown) => Promise<void>) | undefined;
    if (!handler) continue;
    // One job per call, so a failing job does not fail the others.
    await boss.work(name, { batchSize: 1 }, async (jobs) => {
      for (const job of jobs) await handler(job.data);
    });
  }
}
