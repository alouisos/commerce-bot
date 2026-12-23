import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { memberships, sites } from "@/db/schema";
import { QuotaBanner } from "@/components/QuotaBanner";
import { SignStack } from "@/components/SignStack";
import { getAccountForUser } from "@/lib/accounts";
import { isPlatformOwner } from "@/lib/access";
import { requireUser } from "@/lib/session";
import { SignOutButton } from "./sign-out-button";

export default async function AppLayout({ children }: LayoutProps<"/app">) {
  const user = await requireUser();
  const account = await getAccountForUser(user.id);
  // Booking sites get their own nav (SignStack runs above the site layout, so it is told which sites they are).
  const bookingSiteIds = (
    await db
      .select({ id: sites.id })
      .from(sites)
      .innerJoin(memberships, eq(memberships.accountId, sites.accountId))
      .where(and(eq(memberships.userId, user.id), eq(sites.purpose, "booking")))
  ).map((r) => r.id);
  return (
    <div className="cx shell">
      <SignStack area="app" isOwner={isPlatformOwner(user)} bookingSiteIds={bookingSiteIds} foot={<SignOutButton />} />
      <div className="main">
        <QuotaBanner account={account} />
        <main className="main-inner">{children}</main>
      </div>
    </div>
  );
}
