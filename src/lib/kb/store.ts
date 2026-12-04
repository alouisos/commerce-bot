import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { kbChunks, kbSources } from "@/db/schema";
import { getEmbedder } from "@/lib/ai/embed";
import { clearPagePrompts, clearPromptCache } from "@/lib/prompts/cache";

/**
 * Replaces all chunks of a source. Embeds before opening the transaction. Then drops the suggestions the
 * change may have made stale: a crawled page's own (the crawl re-learns only pages whose text changed), or,
 * for the owner's knowledge, every page's.
 */
export async function replaceChunks(input: { sourceId: string; siteId: string; texts: string[] }): Promise<number> {
  const { sourceId, siteId, texts } = input;
  const vectors = texts.length ? await getEmbedder().embed(texts, "document") : [];
  await db.transaction(async (tx) => {
    await tx.delete(kbChunks).where(eq(kbChunks.sourceId, sourceId));
    if (texts.length) {
      await tx
        .insert(kbChunks)
        .values(texts.map((content, ordinal) => ({ sourceId, siteId, ordinal, content, embedding: vectors[ordinal] })));
    }
  });
  const [source] = await db
    .select({ kind: kbSources.kind, url: kbSources.url })
    .from(kbSources)
    .where(eq(kbSources.id, sourceId))
    .limit(1);
  if (source?.kind === "page" && source.url) await clearPagePrompts(siteId, source.url);
  else await clearPromptCache(siteId);
  return texts.length;
}
