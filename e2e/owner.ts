import { expect, type Page } from "@playwright/test";

/**
 * Dono criado pelo projeto `setup` (tests/setup-and-providers.spec.ts), que roda antes dos
 * outros specs no mesmo banco `botbot_e2e`. O teste de Conta troca a senha para `newPassword`:
 * é com ela que os specs seguintes entram.
 */
export const OWNER = {
  name: "Wellington",
  email: "dono@example.com",
  password: "senha-forte-123",
  newPassword: "outra-senha-456",
  workspace: "Loja de Teste",
} as const;

/** Entra com o dono (depois do projeto `setup`) e espera cair em /atendentes. */
export async function signIn(page: Page): Promise<void> {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill(OWNER.newPassword);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/atendentes$/);
}

/** Força o tema por cookie e recarrega. */
export async function setTheme(page: Page, tema: "claro" | "escuro"): Promise<void> {
  const { hostname } = new URL(page.url());
  await page.context().addCookies([{ name: "tema", value: tema, domain: hostname, path: "/" }]);
  await page.reload();
}
