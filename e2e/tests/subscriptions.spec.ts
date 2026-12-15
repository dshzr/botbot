import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { signIn } from "../owner.ts";
import { E2E_FAKE_CLI_DIR } from "../ports.ts";

// Roda depois do projeto `setup`. Os CLIs `claude`/`codex` são os falsos da API
// (apps/api/test/fixtures), apontados por CLAUDE_BIN/CODEX_BIN em start-api.ts; com
// AGENT_SUBSCRIPTIONS_FAKE=1 o turno das assinaturas usa o provedor-agente falso ("eco: …").
test.describe.configure({ mode: "serial" });

const RISK_TEXT =
  "Usar a assinatura num atendente que responde outras pessoas pode ir contra os termos do provedor. A conta pode ser limitada ou bloqueada sem aviso.";

const card = (page: Page, name: "Conta do Claude" | "Conta do ChatGPT") =>
  page.getByRole("region", { name });

const saveButton = (page: Page) =>
  page
    .getByRole("region", { name: "Salvar alterações" })
    .getByRole("button", { name: "Salvar", exact: true });

const conversation = (page: Page) => page.getByRole("log", { name: "Conversa" });
const stepsPanel = (page: Page) => page.getByRole("complementary", { name: "Passos do atendente" });

/** Pids dos logins do CLI falso do Claude (ele grava cada um em `claude-login.pids`). */
function claudeLoginPids(): number[] {
  const file = join(E2E_FAKE_CLI_DIR, "claude-login.pids");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function acceptRisk(page: Page) {
  const risk = page.getByRole("dialog", { name: "Antes de conectar" });
  await expect(risk).toContainText(RISK_TEXT);
  const go = risk.getByRole("button", { name: "Continuar" });
  await expect(go).toBeDisabled();
  await risk.getByText("Entendo o risco").click();
  await go.click();
  await expect(risk).toBeHidden();
}

test("conecta a conta do Claude, usa o modelo da assinatura e desconecta", async ({ page }) => {
  await signIn(page);
  const created = await page.request.post("/api/attendants", {
    data: { name: "Sofia Assinatura" },
  });
  expect(created.status()).toBe(201);
  const attendant = (await created.json()) as { id: string };

  // Dois cartões no topo da tela Provedores, ainda sem conta.
  await page.goto("/configuracoes/provedores");
  const claude = card(page, "Conta do Claude");
  await expect(claude).toContainText("Não conectada");
  await expect(card(page, "Conta do ChatGPT")).toContainText("Não conectada");
  // A versão do CLI aparece desde o primeiro acesso, antes do aviso de risco.
  await expect(claude).toContainText("2.1.347");
  await expect(card(page, "Conta do ChatGPT")).toContainText("codex-cli 0.177.4");

  // Primeiro Conectar → aviso de risco com confirmação → diálogo de login.
  await claude.getByRole("button", { name: "Conectar" }).click();
  await acceptRisk(page);
  const login = page.getByRole("dialog", { name: "Conectar a conta do Claude" });
  const link = login.getByRole("link", { name: /Abrir a página de login/ });
  await expect(link).toHaveAttribute("href", /^https:\/\/claude\.ai\//);
  await expect(link).toHaveAttribute("target", "_blank");
  await login.getByLabel("Cole o código aqui").fill("codigo-certo");
  await login.getByRole("button", { name: "Enviar código" }).click();

  // O status (consultado a cada 2 s) vira conectado: o diálogo fecha e o cartão atualiza.
  await expect(login).toBeHidden();
  await expect(claude).toContainText("Conectada como conta@example.com");
  await expect(claude).toContainText("2.1.347");

  // Editor: o modelo da assinatura aparece com o selo "Assinatura".
  await page.goto(`/atendentes/${attendant.id}`);
  await page
    .getByRole("navigation", { name: "Seções do atendente" })
    .getByRole("button", { name: "Modelo", exact: true })
    .click();
  await page
    .getByLabel("Provedor", { exact: true })
    .selectOption({ label: "Conta do Claude · Assinatura" });
  const model = page.getByRole("radio", { name: /Agente \(teste\)/ });
  await expect(model).toContainText("Assinatura");
  await model.click();
  await saveButton(page).click();
  await expect(page.getByText(/Versão \d+ salva/)).toBeVisible();

  // Janela de teste: responde pelo provedor-agente falso e o custo aparece como "assinatura".
  await page.goto(`/atendentes/${attendant.id}/testar`);
  await page.getByLabel("Mensagem", { exact: true }).fill("olá");
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(conversation(page).getByText("eco: olá", { exact: true })).toBeVisible();
  await expect(stepsPanel(page)).toContainText("Custo");
  await expect(stepsPanel(page)).toContainText("assinatura");

  // Desconectar (com confirmação) → "Não conectada"; o atendente mostra "Provedor removido".
  await page.goto("/configuracoes/provedores");
  await claude.getByRole("button", { name: "Desconectar" }).click();
  const confirm = page.getByRole("dialog", { name: "Desconectar a conta do Claude?" });
  await confirm.getByRole("button", { name: "Desconectar" }).click();
  await expect(claude).toContainText("Não conectada");
  // Sem provedor no banco, a versão continua no cartão.
  await expect(claude).toContainText("2.1.347");

  await page.goto(`/atendentes/${attendant.id}`);
  await page
    .getByRole("navigation", { name: "Seções do atendente" })
    .getByRole("button", { name: "Modelo", exact: true })
    .click();
  await expect(page.getByLabel("Provedor", { exact: true }).locator("option:checked")).toHaveText(
    "Provedor removido",
  );
});

test("código errado mostra o erro e deixa começar de novo", async ({ page }) => {
  await signIn(page);
  await page.goto("/configuracoes/provedores");
  const claude = card(page, "Conta do Claude");
  await expect(claude).toContainText("Não conectada");
  await claude.getByRole("button", { name: "Conectar" }).click();
  // O aviso já foi aceito no teste anterior, mas a desconexão apagou o provedor: pede de novo.
  await acceptRisk(page);
  const login = page.getByRole("dialog", { name: "Conectar a conta do Claude" });
  await login.getByLabel("Cole o código aqui").fill("codigo-errado");
  await login.getByRole("button", { name: "Enviar código" }).click();
  await expect(login.getByRole("alert")).toContainText("O login não foi concluído");
  await login.getByRole("button", { name: "Começar de novo" }).click();
  await expect(login.getByLabel("Cole o código aqui")).toBeVisible();
  await expect(login.getByRole("alert")).toHaveCount(0);
  await login.getByRole("button", { name: "Cancelar" }).click();
  await expect(login).toBeHidden();
  await expect(claude).toContainText("Não conectada");
});

test("cancelar o login encerra o processo do CLI na API", async ({ page }) => {
  await signIn(page);
  await page.goto("/configuracoes/provedores");
  const claude = card(page, "Conta do Claude");
  await expect(claude).toContainText("Não conectada");
  const before = new Set(claudeLoginPids());

  await claude.getByRole("button", { name: "Conectar" }).click();
  // O teste anterior já aceitou o aviso (o provedor continua no banco); rodando sozinho, ele aparece.
  const risk = page.getByRole("dialog", { name: "Antes de conectar" });
  const login = page.getByRole("dialog", { name: "Conectar a conta do Claude" });
  await expect(risk.or(login)).toBeVisible();
  if (await risk.isVisible()) await acceptRisk(page);
  await expect(login.getByRole("link", { name: /Abrir a página de login/ })).toBeVisible();
  const started = claudeLoginPids().filter((pid) => !before.has(pid));
  expect(started.length).toBeGreaterThan(0);
  expect(started.some(alive)).toBe(true);

  await login.getByRole("button", { name: "Cancelar" }).click();
  await expect(login).toBeHidden();
  // O DELETE do login mata o processo do CLI (sem esperar os 10 min do tempo limite).
  await expect.poll(() => started.filter(alive).length, { timeout: 10_000 }).toBe(0);
  await expect(claude).toContainText("Não conectada");
});

test("ChatGPT por código de dispositivo: mostra o código e conecta sem conta", async ({ page }) => {
  await signIn(page);
  await page.goto("/configuracoes/provedores");
  const chatgpt = card(page, "Conta do ChatGPT");
  await expect(chatgpt).toContainText("Não conectada");
  await chatgpt.getByRole("button", { name: "Conectar" }).click();
  await acceptRisk(page);
  const login = page.getByRole("dialog", { name: "Conectar a conta do ChatGPT" });
  await expect(login.getByRole("link", { name: /Abrir a página de login/ })).toHaveAttribute(
    "href",
    /^https:\/\/auth\.openai\.com\//,
  );
  await expect(login).toContainText("ABCD-EFGH");
  await expect(login.getByLabel("Cole o código aqui")).toHaveCount(0);

  // A pessoa aprova no navegador (o CLI falso espera este arquivo).
  writeFileSync(join(E2E_FAKE_CLI_DIR, "codex-approve"), "1");
  await expect(login).toBeHidden();
  await expect(chatgpt).toContainText("Conectada");
  await expect(chatgpt).not.toContainText("Conectada como");
  await expect(chatgpt).toContainText("codex-cli 0.177.4");

  // Limpa: desconecta (o CLI falso apaga o marcador).
  await chatgpt.getByRole("button", { name: "Desconectar" }).click();
  await page
    .getByRole("dialog", { name: "Desconectar a conta do ChatGPT?" })
    .getByRole("button", { name: "Desconectar" })
    .click();
  await expect(chatgpt).toContainText("Não conectada");
});
