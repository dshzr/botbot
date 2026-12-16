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
  globalTeardown: "./global-teardown.ts",
  outputDir: "./test-results",
  use: {
    baseURL: E2E_WEB_URL,
    locale: "pt-BR",
    timezoneId: "America/Sao_Paulo",
    trace: "retain-on-failure",
  },
  projects: [
    // Cria o dono num banco limpo; os outros specs entram com ele (owner.ts).
    {
      name: "setup",
      testMatch: /setup-and-providers\.spec\.ts/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium",
      testIgnore: /(setup-and-providers|copilot)\.spec\.ts/,
      dependencies: ["setup"],
      use: { ...devices["Desktop Chrome"] },
    },
    // O Copiloto cria atendente, FAQ e caixa de entrada (caixa não se apaga): roda depois dos
    // outros specs, que esperam telas vazias.
    {
      name: "copiloto",
      testMatch: /copilot\.spec\.ts/,
      dependencies: ["chromium"],
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: [
    {
      command: "node start-api.ts",
      url: `${E2E_API_URL}/api/setup`,
      reuseExistingServer: false,
      // SIGTERM (não SIGKILL): o app.close() encerra os logins dos CLIs falsos, que rodam em
      // grupo de processo próprio e sobreviveriam a um SIGKILL do grupo do servidor.
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      // Worker de indexação (sem porta): pronto quando loga que está no ar.
      command: "node start-worker.ts",
      wait: { stdout: /worker de conhecimento no ar/ },
      reuseExistingServer: false,
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      // Serviço do WhatsApp em modo falso (harness; ver README.md): pronto quando loga que está no ar.
      command: "node start-whatsapp.ts",
      wait: { stdout: /serviço do whatsapp no ar/ },
      reuseExistingServer: false,
      gracefulShutdown: { signal: "SIGTERM", timeout: 5_000 },
      timeout: 60_000,
      stdout: "pipe",
    },
    {
      command: "pnpm --filter @botbot/web exec next dev --port 3200",
      url: `${E2E_WEB_URL}/api/setup`,
      // `next dev` já liga a reescrita /api/* (só fora de produção); DEV_API_PROXY deixa explícito.
      env: { API_URL: E2E_API_URL, DEV_API_PROXY: "1", NEXT_TELEMETRY_DISABLED: "1" },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
