import { z } from "zod";
import { reportEmailClick } from "@/lib/email/links";
import { hit } from "@/lib/usage/rate-limit";
import { clientIp, corsHeaders, preflight, resolveWidgetRequest, WidgetError, withWidgetErrors } from "@/lib/widget/guard";

const schema = z.object({
  email: z.uuid(),
  ref: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});

/** The widget saw a visit arrive from a link in one of the shop's emails. Same answer whether it counted. */
export const POST = withWidgetErrors(async (req) => {
  const key = new URL(req.url).searchParams.get("key");
  const { site, origin } = await resolveWidgetRequest(req, key);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const input = schema.parse(body);
  if (!(await hit(`click:ip:${clientIp(req)}`, 60, 3600)) || !(await hit(`click:${site.id}:${input.email}`, 20, 3600))) {
    throw new WidgetError(429, "Too many requests");
  }
  await reportEmailClick(site.id, input.email, input.ref);
  return new Response(null, { status: 204, headers: corsHeaders(origin) });
});

export const OPTIONS = preflight;
