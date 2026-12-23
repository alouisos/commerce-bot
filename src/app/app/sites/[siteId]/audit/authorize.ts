import { notFound } from "next/navigation";
import { requireSiteAccess } from "@/lib/access";
import { NotFoundError } from "@/lib/errors";
import { requireUser } from "@/lib/session";

/** The signed-in user, once they are known to have access to the site; anyone else gets a 404. */
export async function authorizeSite(siteId: string): Promise<{ userId: string }> {
  const user = await requireUser();
  try {
    await requireSiteAccess(user.id, siteId);
  } catch (err) {
    if (err instanceof NotFoundError) notFound();
    throw err;
  }
  return { userId: user.id };
}
