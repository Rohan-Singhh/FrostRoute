import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests of the whole guided flow. By default they run against a
 * local dev server (the same API code on in-memory storage); set E2E_URL to
 * run them against the hosted site instead, e.g.
 *   E2E_URL=https://frostroute.amplify.app npm run e2e
 * Install the browser once with `npx playwright install chromium`.
 */
const hosted = process.env.E2E_URL;
const local = "http://localhost:5174";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 240_000,
  expect: { timeout: 30_000 },
  workers: 1,
  // On CI, also write an HTML report: the workflow keeps it when a test fails.
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: hosted ?? local, trace: "off" },
  projects: [
    { name: "desktop", use: { viewport: { width: 1440, height: 900 } } },
    {
      name: "phone",
      use: { ...devices["iPhone 13"], browserName: "chromium" },
    },
  ],
  ...(hosted
    ? {}
    : {
        webServer: {
          command: "npx vite apps/web --port 5174 --strictPort",
          url: local,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      }),
});
