import { defineConfig } from "@playwright/test";
import { APP_PORT } from "./tests/e2e/app-port";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://concierge:concierge@localhost:5433/concierge";
process.env.DATABASE_URL = databaseUrl;
// The app's port; override when something else already uses 3000. The widget fixture pages assume the default.
const appPort = APP_PORT;
const env = {
  DATABASE_URL: databaseUrl,
  APP_URL: `http://localhost:${appPort}`,
  BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-0123456789",
  FAKE_MODEL: "true",
  FAKE_EMBEDDINGS: "true",
  // `npm start` runs with NODE_ENV=production, where fakes are refused unless explicitly allowed.
  ALLOW_FAKES_IN_PRODUCTION: "true",
  STORAGE_DRIVER: "local",
};

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "*.spec.ts",
  globalSetup: "./tests/e2e/seed.ts",
  workers: 1,
  retries: 0,
  timeout: 30_000,
  use: {
    baseURL: "http://localhost:4100",
    launchOptions: { executablePath: process.env.CHROMIUM_PATH ?? "/usr/bin/chromium", args: ["--no-sandbox"] },
  },
  webServer: [
    {
      command: "node tests/e2e/static-server.mjs",
      url: "http://localhost:4100",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: `npm run build && npm start -- -p ${appPort}`,
      url: `http://localhost:${appPort}/widget.js`,
      timeout: 300_000,
      reuseExistingServer: !process.env.CI,
      env,
    },
    // Opt-in (E2E_AUDIT=1): the worker shares the dev database, schedules cron jobs and drains queued jobs.
    ...(process.env.E2E_AUDIT === "1"
      ? [
          {
            // Runs queued jobs (the audit run) against the same database.
            command: "npm run worker",
            wait: { stdout: /\[worker\] started/ },
            timeout: 120_000,
            reuseExistingServer: false,
            env,
          },
        ]
      : []),
  ],
});
