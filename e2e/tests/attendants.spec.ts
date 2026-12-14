import { expect, type Page, test } from "@playwright/test";
import { setTheme, signIn } from "../owner.ts";

// Roda depois do projeto `setup` (dono já criado, banco sem atendentes).
test.describe.configure({ mode: "serial" });

/** Pasta das capturas de tela (opcional): `E2E_SCREENS_DIR=/caminho pnpm e2e`. */
const SCREENS = process.env.E2E_SCREENS_DIR;

/**
 * Captura da janela (não `fullPage`: a barra lateral e a barra de salvar são fixas e saem
 * erradas na página inteira) com altura suficiente para a seção.
 */
async function shot(page: Page, name: string, height: number) {
  await page.setViewportSize({ width: 1280, height });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300); // fim de animações
  await page.screenshot({ path: `${SCREENS}/${name}.png`, caret: "initial" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

const NEW_INSTRUCTIONS = "Você é a Ana, da Loja de Teste. Responda sempre com gentileza.";

function section(page: Page, name: string) {
  return page
    .getByRole("navigation", { name: "Seções do atendente" })
    .getByRole("button", { name, exact: true })
    .click();
}

const saveButton = (page: Page) =>
  page
    .getByRole("region", { name: "Salvar alterações" })
    .getByRole("button", { name: "Salvar", exact: true });

const versionItems = (page: Page) =>
  page.getByRole("list", { name: "Versões" }).getByRole("listitem");

test("cria, edita, versiona, restaura, pausa em lote e busca atendentes", async ({ page }) => {
  await signIn(page);

  // Provedor de teste (`fake`, só existe com NODE_ENV=test) para a seção Modelo.
  const created = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor de teste" },
  });
  expect(created.status()).toBe(201);

  await expect(page.getByRole("heading", { level: 1, name: "Atendentes IA" })).toBeVisible();

  // Novo atendente → editor.
  await page.getByRole("button", { name: "Novo atendente" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Nome").fill("Ana");
  await dialog.getByRole("button", { name: "Criar" }).click();
  await expect(page).toHaveURL(/\/atendentes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "Ana" })).toBeVisible();
  const editorUrl = page.url();

  // Volta para a lista: Ana aparece Ativa e sem mensagens ("Nunca").
  await page.getByRole("link", { name: "Atendentes IA" }).first().click();
  await expect(page).toHaveURL(/\/atendentes$/);
  const anaRow = page.getByRole("row", { name: /Ana/ });
  await expect(anaRow).toContainText("Ativo");
  await expect(anaRow).toContainText("Nunca");

  // Editar instruções e salvar → versão 2.
  await anaRow.getByRole("link", { name: "Ana" }).click();
  await expect(page).toHaveURL(editorUrl);
  const instructions = page.getByLabel("Instruções");
  const oldInstructions = await instructions.inputValue();
  expect(oldInstructions).toContain("Você é Ana");
  if (SCREENS) {
    await setTheme(page, "claro");
    await shot(page, "task-10-editor-prompt-claro", 1560);
  }
  // A prévia da foto só carrega com um endereço http(s) válido (nada de GET por tecla).
  const requested: string[] = [];
  const onRequest = (r: { url: () => string }) => requested.push(r.url());
  page.on("request", onRequest);
  await page.getByLabel("Foto (endereço da imagem)").fill("h");
  await page.waitForTimeout(700);
  page.off("request", onRequest);
  expect(requested.filter((u) => /\/atendentes\/h$/.test(u))).toEqual([]);
  await page.getByLabel("Foto (endereço da imagem)").fill("");

  await instructions.fill(NEW_INSTRUCTIONS);
  await expect(page.getByText("Alterações não salvas")).toBeVisible();

  // Sair com alterações não salvas pede confirmação.
  await page.getByRole("link", { name: "Atendentes IA" }).first().click();
  const leave = page.getByRole("dialog");
  await expect(leave.getByText("Sair sem salvar?")).toBeVisible();
  await leave.getByRole("button", { name: "Continuar editando" }).click();
  await expect(page).toHaveURL(editorUrl);

  await saveButton(page).click();
  await expect(page.getByText("Versão 2 salva")).toBeVisible();
  await expect(page.getByText("Alterações não salvas")).toHaveCount(0);

  await section(page, "Versões");
  await expect(versionItems(page)).toHaveCount(2);

  // "Ver" mostra a versão 1 só para leitura (instruções antigas).
  await versionItems(page)
    .filter({ hasText: "Versão 1" })
    .getByRole("button", { name: "Ver", exact: true })
    .click();
  const view = page.getByRole("dialog");
  await expect(view.getByRole("heading", { name: "Versão 1" })).toBeVisible();
  await expect(view).toContainText(oldInstructions);
  await view.getByRole("button", { name: "Fechar" }).first().click();
  await expect(view).toBeHidden();

  // Restaurar a versão 1 → instruções antigas voltam e há 3 versões.
  await versionItems(page)
    .filter({ hasText: "Versão 1" })
    .getByRole("button", { name: "Restaurar" })
    .click();
  const confirm = page.getByRole("dialog");
  await expect(confirm.getByText("Restaurar a versão 1?")).toBeVisible();
  await confirm.getByRole("button", { name: "Restaurar" }).click();
  await expect(versionItems(page)).toHaveCount(3);
  await expect(versionItems(page).first()).toContainText("Versão 3");
  await section(page, "Prompt");
  await expect(page.getByLabel("Instruções")).toHaveValue(oldInstructions);

  // Seções sem dados ainda explicam de onde vêm.
  await section(page, "Conhecimento");
  await expect(page.getByText("FAQ de Atendimento", { exact: false }).first()).toBeVisible();

  // Modelo: provedor e modelo com busca, contexto, e erro de validação no campo.
  await section(page, "Modelo");
  await page.getByLabel("Provedor", { exact: true }).selectOption({ label: "Provedor de teste" });
  await page.getByLabel("Buscar modelo").fill("eco");
  const eco = page.getByRole("radio", { name: /Eco \(teste\)/ });
  await expect(eco).toBeVisible();
  await expect(page.getByText("8 mil tokens").first()).toBeVisible();
  await eco.click();
  await expect(eco).toBeChecked();
  const maxTokens = page.getByLabel("Limite da resposta (tokens)");
  await maxTokens.fill("10");
  await saveButton(page).click();
  await expect(page.getByText("Entre 64 e 32.000.")).toBeVisible();
  await maxTokens.fill("2048");
  await saveButton(page).click();
  await expect(page.getByText("Versão 4 salva")).toBeVisible();
  if (SCREENS) {
    await setTheme(page, "escuro");
    await section(page, "Modelo");
    await expect(page.getByRole("radio", { name: /Eco \(teste\)/ })).toBeChecked();
    await shot(page, "task-10-editor-modelo-escuro", 1240);
    await setTheme(page, "claro");
  }

  // Depois de recarregar, o modelo escolhido continua.
  await page.reload();
  await section(page, "Modelo");
  await expect(page.getByLabel("Provedor", { exact: true })).toHaveValue(/[0-9a-f-]{36}/);
  await expect(page.getByRole("radio", { name: /Eco \(teste\)/ })).toBeChecked();
  await expect(page.getByLabel("Limite da resposta (tokens)")).toHaveValue("2048");

  // Segundo atendente pela lista.
  await page.goto("/atendentes");
  await page.getByRole("button", { name: "Novo atendente" }).first().click();
  await page.getByRole("dialog").getByLabel("Nome").fill("Bruno");
  await page.getByRole("dialog").getByRole("button", { name: "Criar" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Bruno" })).toBeVisible();
  await page.goto("/atendentes");

  // Pausar em lote.
  await page.getByRole("checkbox", { name: "Selecionar Ana" }).click();
  await page.getByRole("checkbox", { name: "Selecionar Bruno" }).click();
  await expect(page.getByText("2 selecionados")).toBeVisible();
  await page
    .getByRole("toolbar", { name: "Ações em lote" })
    .getByRole("button", { name: "Pausar" })
    .click();
  await expect(page.getByRole("row", { name: /Ana/ })).toContainText("Pausado");
  await expect(page.getByRole("row", { name: /Bruno/ })).toContainText("Pausado");

  // Grade mostra os mesmos atendentes.
  await page.getByRole("radio", { name: "Grade" }).click();
  await expect(page.getByRole("link", { name: "Bruno" })).toBeVisible();
  await page.getByRole("radio", { name: "Lista" }).click();

  if (SCREENS) {
    await setTheme(page, "claro");
    await expect(page.getByRole("row", { name: /Ana/ })).toBeVisible();
    await page.getByRole("checkbox", { name: "Selecionar Ana" }).click();
    await shot(page, "task-10-lista-claro", 720);
    await page.getByRole("button", { name: "Limpar seleção" }).click();
  }

  // Buscar "an" filtra (usa ?q= na API).
  await page.getByLabel("Buscar atendentes").fill("an");
  await expect(page.getByRole("row", { name: /Bruno/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Ana/ })).toBeVisible();
  await page.getByLabel("Buscar atendentes").fill("");
  await expect(page.getByRole("row", { name: /Bruno/ })).toBeVisible();

  // Excluir em lote pede confirmação.
  await page.getByRole("checkbox", { name: "Selecionar Bruno" }).click();
  await page
    .getByRole("toolbar", { name: "Ações em lote" })
    .getByRole("button", { name: "Excluir" })
    .click();
  const del = page.getByRole("dialog");
  await expect(del.getByText("Excluir 1 atendente?")).toBeVisible();
  await del.getByRole("button", { name: "Excluir" }).click();
  await expect(page.getByRole("row", { name: /Bruno/ })).toHaveCount(0);
  await expect(page.getByRole("row", { name: /Ana/ })).toBeVisible();
});
