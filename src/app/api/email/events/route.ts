import { env } from "@/lib/env";
import { handleProviderEvent, verifyWebhook, type ProviderEvent } from "@/lib/email/events";

const text = (body: string, status: number) =>
  new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/** Resend's webhook: bounces and complaints. Signed with RESEND_WEBHOOK_SECRET; anything unsigned is refused. */
export async function POST(req: Request): Promise<Response> {
  const secret = env.RESEND_WEBHOOK_SECRET;
  if (!secret) return text("Webhook not configured", 503);
  const body = await req.text();
  const ok = verifyWebhook(
    body,
    {
      id: req.headers.get("svix-id"),
      timestamp: req.headers.get("svix-timestamp"),
      signature: req.headers.get("svix-signature"),
    },
    secret,
  );
  if (!ok) return text("Invalid signature", 401);
  let event: ProviderEvent;
  try {
    event = JSON.parse(body) as ProviderEvent;
  } catch {
    return text("Invalid JSON", 400);
  }
  // A failure answers 500, so the provider retries the event later.
  await handleProviderEvent(event);
  return text("ok", 200);
}
