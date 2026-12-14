import { defineConfig, devices } from "@playwright/test";
import { E2E_API_URL, E2E_WEB_URL } from "./ports.ts";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  outputDir: "./test-results",
  use: {
    baseURL: E2E_WEB_URL,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "node start-api.ts",
      url: `${E2E_API_URL}/api/setup`,
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      command: "pnpm --filter @botbot/web exec next dev --port 3200",
      url: `${E2E_WEB_URL}/api/setup`,
      env: { API_URL: E2E_API_URL, NEXT_TELEMETRY_DISABLED: "1" },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
