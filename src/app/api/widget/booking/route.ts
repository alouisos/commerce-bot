import { after } from "next/server";
import { createBooking } from "@/lib/bookings/create";
import { clientIp, json, preflight, resolveWidgetRequest, withWidgetErrors } from "@/lib/widget/guard";

export const POST = withWidgetErrors(async (req) => {
  const key = new URL(req.url).searchParams.get("key");
  const { site, origin } = await resolveWidgetRequest(req, key);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  // The emails (`sent`, which never rejects) finish after the 201 goes out; the visitor doesn't wait on them.
  const { sent } = await createBooking(site, body, clientIp(req));
  try {
    after(() => sent);
  } catch {
    // No request scope (called directly, as in tests): the promise still runs, just unscheduled.
  }
  return json({ ok: true }, 201, origin);
});

export const OPTIONS = preflight;
