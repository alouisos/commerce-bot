import { expect, test } from "@playwright/test";
import { APP_PORT } from "./app-port";
import { E2E_OWNER_EMAIL, E2E_OWNER_PASSWORD } from "./seed";

// Opt-in: this spec starts a pg-boss worker, which shares the dev database. Run it with
//   E2E_AUDIT=1 [E2E_APP_PORT=3100] CHROMIUM_PATH=... npx playwright test tests/e2e/audit.spec.ts
// It uses the database named by DATABASE_URL (default: the dev DB on :5433), which must be migrated
// (`npm run db:migrate`), and no other worker may be running on that database.

// The app runs on its own port; the page's baseURL is the fixture site's.
const APP = `http://localhost:${APP_PORT}`;

test.skip(process.env.E2E_AUDIT !== "1", "Set E2E_AUDIT=1 to run: it starts a worker on the dev database.");

test("audit: suggest, save, run, fix, apply, undo", async ({ page }) => {
  test.setTimeout(120_000);

  // Sign in as the seeded owner and open the seeded site's Audit page.
  await page.goto(`${APP}/sign-in`);
  await page.getByLabel("Email").fill(E2E_OWNER_EMAIL);
  await page.getByLabel("Password").fill(E2E_OWNER_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(`${APP}/app`);
  await page.getByRole("link", { name: "E2E Shop" }).click();
  await page.waitForURL(/\/app\/sites\/[^/]+\/overview/);
  await page.goto(page.url().replace(/\/overview.*$/, "/audit"));
  await expect(page.getByRole("heading", { name: "Audit", level: 2 })).toBeVisible();

  // Suggest questions, then save the two suggestions.
  await page.getByRole("button", { name: "Suggest questions" }).click();
  const review = page.getByRole("group", { name: "Suggested questions" });
  await expect(review).toBeVisible({ timeout: 15_000 });
  await review.getByRole("button", { name: /^Save 2 questions/ }).click();
  const saved = page.getByRole("list", { name: "Saved questions" });
  await expect(saved.getByText("Which shampoo is best for dry hair?", { exact: true })).toBeVisible();
  await expect(saved.getByText("No, never coloured it.", { exact: true })).toBeVisible();

  // Run the audit: the worker answers each question and the fake reviewer calls both good.
  await page.getByRole("button", { name: "Run audit" }).click();
  await expect(page.getByText("No problems found.")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Good answers (2)")).toBeVisible();

  // The owner disagrees with one answer: it becomes a problem and offers a fix.
  await page.getByText("Good answers (2)").click();
  await page.locator("summary", { hasText: "Which shampoo is best for dry hair?" }).click();
  await page.getByRole("button", { name: "This is wrong" }).click();
  const problems = page.getByRole("list", { name: "Problems" });
  const suggestFix = problems.getByRole("button", { name: "Suggest a fix" });
  await expect(suggestFix).toBeVisible();

  const fixHeading = problems.getByRole("heading", { name: "Suggest a fix" });
  const preview = () => problems.getByRole("button", { name: "Preview the answer" });

  // Focus: into the fix on open, back to the opener on Cancel.
  await suggestFix.click();
  await expect(fixHeading).toBeFocused();
  await problems.getByRole("button", { name: "Suggest a change" }).click();
  await expect(preview()).toBeVisible();
  await problems.getByRole("button", { name: "Cancel" }).click();
  await expect(suggestFix).toBeFocused();

  // Again: preview moves focus to Apply, which applies the change.
  await suggestFix.click();
  await expect(fixHeading).toBeFocused();
  await problems.getByRole("button", { name: "Suggest a change" }).click();
  await preview().click();
  const apply = problems.getByRole("button", { name: "Apply this change" });
  // Soft: a failure here is reported but the rest of the flow still runs.
  await expect.soft(apply, "Apply takes focus once the preview is in").toBeFocused();
  await expect(problems.getByText("The reviewer finds this answer good.")).toBeVisible();
  await apply.click();
  await expect(problems.getByText(/Applied, and the question is saved/)).toBeVisible();

  // Close returns focus to the opener, and the change is listed in the levers with Undo.
  await problems.getByRole("button", { name: "Close" }).click();
  await expect(suggestFix).toBeFocused();
  const changes = page.getByRole("region", { name: "Recent changes" });
  await expect(changes.getByText("Guardrails edited")).toBeVisible();
  await expect(changes.getByText(/from a suggested fix/)).toBeVisible();
  await expect(changes.getByText("Only recommend colour-care products to visitors whose hair is coloured.")).toBeVisible();
  await changes.getByRole("button", { name: "Undo" }).click();
  await expect(changes.getByText("Undone")).toBeVisible();
  await expect(page.getByLabel(/^Guardrails/)).not.toHaveValue(/colour-care/);
});
