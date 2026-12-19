import { getStorage } from "@/lib/storage";
import { isUuid } from "@/lib/widget/conversation";

const FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg)$/;
const notFound = () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/**
 * A shop's email logo, for the mail clients that load it. Every logo the shop uploaded stays served, so
 * emails already delivered keep theirs after a change. The random file name is the only way in.
 */
export async function GET(_req: Request, ctx: RouteContext<"/e/logo/[siteId]/[file]">): Promise<Response> {
  const { siteId, file } = await ctx.params;
  if (!isUuid(siteId) || !FILE.test(file)) return notFound();
  const obj = await getStorage().get(`sites/${siteId}/email-logo/${file}`);
  if (!obj) return notFound();
  return new Response(obj.body as BodyInit, {
    headers: {
      "Content-Type": obj.contentType,
      // A file never changes under its name.
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
