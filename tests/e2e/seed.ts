import { randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { account as authAccount, accounts, memberships, siteGreetings, sites, user } from "../../src/db/schema";

/** Public key baked into tests/e2e/fixture-site/*.html. */
export const E2E_PUBLIC_KEY = "pk_e2e_fixture";
/** A verified owner of the seeded account, for the signed-in specs. Test-only values for the e2e database. */
export const E2E_OWNER_EMAIL = "e2e-owner@example.test";
export const E2E_OWNER_PASSWORD = "e2e-owner-password-123";
export const E2E_GREETING_EL = "Καλώς ήρθατε στο e2e κατάστημα!";
export const E2E_GREETING_EN = "Welcome to the e2e shop!";

/**
 * Idempotent: removes only the rows this seed created (matched by its fixed
 * public key) and recreates them. Never truncates anything.
 */
export async function seed(databaseUrl: string) {
  const sql = postgres(databaseUrl, { max: 1 });
  const db = drizzle(sql);
  try {
    const old = await db.select().from(sites).where(eq(sites.publicKey, E2E_PUBLIC_KEY));
    for (const s of old) await db.delete(accounts).where(eq(accounts.id, s.accountId)); // cascades
    await db.delete(user).where(eq(user.email, E2E_OWNER_EMAIL)); // cascades its sessions and membership
    const [account] = await db.insert(accounts).values({ name: "E2E Account", plan: "complimentary" }).returning();
    const [site] = await db
      .insert(sites)
      .values({
        accountId: account.id,
        name: "E2E Shop",
        baseUrl: "http://localhost:4100",
        allowedOrigins: ["http://localhost:4100"],
        publicKey: E2E_PUBLIC_KEY,
        defaultLanguage: "el",
        botName: "Ask Jo",
      })
      .returning();
    const userId = randomUUID();
    await db.insert(user).values({ id: userId, name: "E2E Owner", email: E2E_OWNER_EMAIL, emailVerified: true });
    await db.insert(authAccount).values({
      id: randomUUID(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(E2E_OWNER_PASSWORD),
    });
    await db.insert(memberships).values({ accountId: account.id, userId, role: "owner" });
    await db.insert(siteGreetings).values([
      { siteId: site.id, language: "el", message: E2E_GREETING_EL },
      { siteId: site.id, language: "en", message: E2E_GREETING_EN },
    ]);
  } finally {
    await sql.end();
  }
}

export default async function globalSetup() {
  await seed(process.env.DATABASE_URL ?? "postgres://concierge:concierge@localhost:5433/concierge");
}
