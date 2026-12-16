import { expect, test } from "@playwright/test";
import { OWNER, setTheme } from "../owner.ts";

// Um fluxo só, em ordem: o banco começa limpo (start-api.ts recria `botbot_e2e`).
test.describe.configure({ mode: "serial" });

const KEY = "sk-or-teste-1234";

/** Pasta das capturas de tela (opcional): `E2E_SCREENS_DIR=/caminho pnpm e2e`. */
const SCREENS = process.env.E2E_SCREENS_DIR;

test("dono configura, sai, entra e cadastra o OpenRouter sem a chave vazar", async ({ page }) => {
  // Banco limpo: a raiz manda para o primeiro acesso.
  await page.goto("/");
  await expect(page).toHaveURL(/\/configurar$/);
  // Sem SETUP_TOKEN no E2E, o campo do token não aparece.
  await expect(page.getByLabel("Token de configuração")).toHaveCount(0);

  await page.getByLabel("Seu nome").fill(OWNER.name);
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill(OWNER.password);
  await page.getByLabel("Nome da empresa").fill(OWNER.workspace);
  await page.getByRole("button", { name: "Criar conta" }).click();

  // Cai no painel (Atendentes IA) com a barra lateral completa.
  await expect(page).toHaveURL(/\/atendentes$/);
  await expect(page.getByRole("heading", { level: 1, name: "Atendentes IA" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Menu principal" });
  for (const item of [
    "Atendentes IA",
    "FAQ de Atendimento",
    "Modelos",
    "Caixas de Entrada",
    "Conectores",
    "Conversas",
    "Configurações",
  ]) {
    await expect(nav.getByRole("link", { name: item })).toBeVisible();
  }
  if (SCREENS) {
    await setTheme(page, "claro");
    await page.screenshot({ path: `${SCREENS}/task-9-painel-claro.png`, fullPage: true });
  }

  // Conectores ainda sem nenhum: estado vazio com o botão de criar.
  await nav.getByRole("link", { name: "Conectores" }).click();
  await expect(page.getByText("Nenhum conector ainda")).toBeVisible();

  // Depois de configurar, /configurar não abre mais.
  await page.goto("/configurar");
  await expect(page).toHaveURL(/\/atendentes$/);

  // Sair → /entrar; o painel exige sessão.
  await page.getByRole("button", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto("/configuracoes/provedores");
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/entrar$/);

  // Senha errada mostra erro e não entra.
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill("senha-errada-999");
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page.getByText("E-mail ou senha incorretos.")).toBeVisible();
  await expect(page).toHaveURL(/\/entrar$/);

  await page.getByLabel("Senha").fill(OWNER.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/atendentes$/);

  // Configurações → Provedores de IA.
  await nav.getByRole("link", { name: "Configurações" }).click();
  await page.getByRole("link", { name: /Provedores de IA/ }).click();
  await expect(page).toHaveURL(/\/configuracoes\/provedores$/);
  await expect(page.getByRole("heading", { level: 1, name: "Provedores de IA" })).toBeVisible();

  await page.getByRole("button", { name: "Adicionar provedor" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tipo").selectOption("openrouter");
  await dialog.getByLabel("Nome").fill("Meu OpenRouter");
  await dialog.getByLabel("Chave de API").fill(KEY);
  if (SCREENS) {
    await page.waitForTimeout(500); // fim da animação de abertura
    await page.screenshot({ path: `${SCREENS}/task-9-dialogo-provedor.png` });
  }
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(dialog).toBeHidden();

  const row = page.getByRole("row", { name: /Meu OpenRouter/ });
  await expect(row).toBeVisible();
  await expect(row).toContainText("••••1234");
  await expect(row).toContainText("OpenRouter");

  // A chave não aparece em lugar nenhum da página (texto, atributos, campos).
  expect(await page.content()).not.toContain(KEY);
  const values = await page
    .locator("input, textarea")
    .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
  expect(values.join("\n")).not.toContain(KEY);

  // Depois de recarregar, a lista continua só com os 4 últimos.
  await page.reload();
  await expect(page.getByRole("row", { name: /Meu OpenRouter/ })).toContainText("••••1234");
  expect(await page.content()).not.toContain(KEY);

  // Reabrir o formulário: o campo da chave vem vazio.
  await page.getByRole("button", { name: "Adicionar provedor" }).click();
  await expect(page.getByRole("dialog").getByLabel("Chave de API")).toHaveValue("");
  await page.keyboard.press("Escape");

  if (SCREENS) {
    await setTheme(page, "escuro");
    await expect(page.getByRole("row", { name: /Meu OpenRouter/ })).toBeVisible();
    await page.screenshot({ path: `${SCREENS}/task-9-provedores-escuro.png`, fullPage: true });
  }
});

test("edita o provedor: renomeia e troca a chave sem vazar; atendente continua ligado", async ({
  page,
}) => {
  const NEW_KEY = "sk-or-nova-chave-5678";
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill(OWNER.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/atendentes$/);

  // Atendente que usa o provedor (criado pela API e apagado no fim: os outros specs começam
  // sem atendentes).
  const providers = (await (await page.request.get("/api/providers")).json()) as {
    id: string;
    name: string;
  }[];
  const providerId = providers.find((p) => p.name === "Meu OpenRouter")?.id;
  expect(providerId).toBeTruthy();
  const created = await page.request.post("/api/attendants", { data: { name: "Usa OpenRouter" } });
  expect(created.status()).toBe(201);
  const attendant = await created.json();
  const config = {
    ...attendant.config,
    model: { ...attendant.config.model, providerId, model: "openai/gpt-4o-mini" },
  };
  const put = await page.request.put(`/api/attendants/${attendant.id}`, { data: { config } });
  expect(put.status()).toBe(200);

  await page.goto("/configuracoes/provedores");
  let row = page.getByRole("row", { name: /Meu OpenRouter/ });
  await row.getByRole("button", { name: "Editar" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Editar provedor" })).toBeVisible();
  await expect(dialog.getByLabel("Nome")).toHaveValue("Meu OpenRouter");
  // Campo da chave vazio, só com os 4 últimos como dica.
  const secretField = dialog.getByLabel("Chave de API");
  await expect(secretField).toHaveValue("");
  await expect(secretField).toHaveAttribute("placeholder", "••••1234");

  await dialog.getByLabel("Nome").fill("OpenRouter Principal");
  await secretField.fill(NEW_KEY);
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(dialog).toBeHidden();

  row = page.getByRole("row", { name: /OpenRouter Principal/ });
  await expect(row).toContainText("••••5678");
  await expect(page.getByRole("row", { name: /Meu OpenRouter/ })).toHaveCount(0);

  const noKeys = async () => {
    const html = await page.content();
    expect(html).not.toContain(KEY);
    expect(html).not.toContain(NEW_KEY);
    const values = await page
      .locator("input, textarea")
      .evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    expect(values.join("\n")).not.toContain(NEW_KEY);
  };
  await noKeys();
  await page.reload();
  await expect(page.getByRole("row", { name: /OpenRouter Principal/ })).toContainText("••••5678");
  await noKeys();

  // Editar de novo com o campo vazio mantém a chave.
  await page
    .getByRole("row", { name: /OpenRouter Principal/ })
    .getByRole("button", { name: "Editar" })
    .click();
  await expect(dialog.getByLabel("Chave de API")).toHaveValue("");
  await expect(dialog.getByLabel("Chave de API")).toHaveAttribute("placeholder", "••••5678");
  await dialog.getByLabel("Nome").fill("Meu OpenRouter");
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("row", { name: /Meu OpenRouter/ })).toContainText("••••5678");
  await noKeys();

  // O atendente continua apontando para o mesmo provedor.
  const after = await (await page.request.get(`/api/attendants/${attendant.id}`)).json();
  expect(after.config.model.providerId).toBe(providerId);
  expect((await page.request.delete(`/api/attendants/${attendant.id}`)).status()).toBeLessThan(300);
});

test("Configurações → Conta altera nome, fuso e senha", async ({ page }) => {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill(OWNER.password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/atendentes$/);

  await page.goto("/configuracoes/conta");
  await expect(page.getByRole("heading", { level: 1, name: "Conta" })).toBeVisible();
  await expect(page.getByLabel("Fuso horário")).toHaveValue("America/Sao_Paulo");
  await page.getByLabel("Nome do workspace").fill("Loja Renomeada");
  await page.getByLabel("Fuso horário").selectOption("America/Manaus");
  await page.getByRole("button", { name: "Salvar alterações" }).click();
  await expect(page.getByText("Conta atualizada")).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Nome do workspace")).toHaveValue("Loja Renomeada");
  await expect(page.getByLabel("Fuso horário")).toHaveValue("America/Manaus");

  // Troca de senha (Better Auth): senha atual errada falha; a certa troca e vale no próximo login.
  const NEW_PASSWORD = OWNER.newPassword;
  await page.getByLabel("Senha atual").fill("senha-errada-999");
  await page.getByLabel("Nova senha", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirmar nova senha").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Trocar senha" }).click();
  await expect(page.getByText("Senha atual incorreta.")).toBeVisible();
  await page.getByLabel("Senha atual").fill(OWNER.password);
  await page.getByRole("button", { name: "Trocar senha" }).click();
  await expect(page.getByText("Senha alterada")).toBeVisible();

  await page.context().clearCookies();
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(OWNER.email);
  await page.getByLabel("Senha").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Entrar" }).click();
  await expect(page).toHaveURL(/\/atendentes$/);

  if (SCREENS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/configuracoes");
    await page.screenshot({ path: `${SCREENS}/task-9-celular.png` });
  }
});
