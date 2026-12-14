import { expect, type Page, test } from "@playwright/test";
import { setTheme, signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Cria os próprios dados (provedor `fake` e atendentes com
// nomes únicos), sem depender do que os outros specs deixaram no banco.
test.describe.configure({ mode: "serial" });

/** Pasta das capturas de tela (opcional): `E2E_SCREENS_DIR=/caminho pnpm e2e`. */
const SCREENS = process.env.E2E_SCREENS_DIR;

async function shot(page: Page, name: string, height: number) {
  await page.setViewportSize({ width: 1280, height });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300); // fim de animações
  await page.screenshot({ path: `${SCREENS}/${name}.png`, caret: "initial" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

type Detail = { id: string; config: { model: Record<string, unknown> } };

async function createAttendant(page: Page, name: string): Promise<Detail> {
  const res = await page.request.post("/api/attendants", { data: { name } });
  expect(res.status()).toBe(201);
  return (await res.json()) as Detail;
}

const conversation = (page: Page) => page.getByRole("log", { name: "Conversa" });
const stepsPanel = (page: Page) => page.getByRole("complementary", { name: "Passos do atendente" });

async function send(page: Page, text: string) {
  await page.getByLabel("Mensagem", { exact: true }).fill(text);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
}

test("conversa com o atendente, mostra os passos e avisa quando falta modelo", async ({ page }) => {
  await signIn(page);

  // Provedor `fake` (só com NODE_ENV=test): responde "eco: <mensagem>".
  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor da janela de teste" },
  });
  expect(prov.status()).toBe(201);
  const providerId = ((await prov.json()) as { id: string }).id;

  // Atendente com modelo (`eco`) e outro sem modelo.
  const clara = await createAttendant(page, "Clara Teste");
  const put = await page.request.put(`/api/attendants/${clara.id}`, {
    data: {
      config: { ...clara.config, model: { ...clara.config.model, providerId, model: "eco" } },
    },
  });
  expect(put.status()).toBe(200);
  const semModelo = await createAttendant(page, "Sem Modelo Teste");

  // "Conversar" na lista abre a janela de teste.
  await page.goto("/atendentes");
  await page
    .getByRole("row", { name: /Clara Teste/ })
    .getByRole("link", { name: "Conversar" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/atendentes/${clara.id}/testar$`));
  await expect(conversation(page).getByText("Em que posso ajudar?")).toBeVisible();

  // Primeira mensagem → resposta do modelo falso.
  await send(page, "olá");
  await expect(conversation(page).getByText("olá", { exact: true })).toBeVisible();
  await expect(conversation(page).getByText("eco: olá", { exact: true })).toBeVisible();
  await expect(stepsPanel(page)).toContainText("Tokens");
  await expect(stepsPanel(page)).toContainText("eco");

  // Ferramenta de transferência → passo no painel e selo na resposta.
  await send(page, "#ferramenta:passar_para_humano");
  await expect(conversation(page).getByText("passaria para humano")).toBeVisible();
  await expect(stepsPanel(page)).toContainText("passar_para_humano");
  // A resposta do primeiro turno continua na conversa depois do segundo.
  await expect(conversation(page).getByText("eco: olá", { exact: true })).toBeVisible();

  if (SCREENS) {
    await setTheme(page, "claro");
    // Recarregar zera a conversa (não é salva): refaz os dois turnos para a captura.
    await send(page, "olá");
    await expect(conversation(page).getByText("eco: olá", { exact: true })).toBeVisible();
    await send(page, "#ferramenta:passar_para_humano");
    await expect(conversation(page).getByText("passaria para humano")).toBeVisible();
    await stepsPanel(page).getByText("Entrada e saída").first().click();
    await shot(page, "task-11-playground-claro", 860);
    // Celular: o painel de passos vira uma folha.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Passos", exact: true }).click();
    await expect(
      page.getByRole("dialog").getByText("passar_para_humano", { exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SCREENS}/task-11-passos-celular.png`, caret: "initial" });
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  // "Nova conversa" limpa tudo.
  await page.getByRole("button", { name: "Nova conversa" }).click();
  await expect(conversation(page).getByText("Em que posso ajudar?")).toBeVisible();
  await expect(conversation(page).getByText("eco: olá", { exact: true })).toHaveCount(0);

  // Modelo só para o teste: com o provedor e sem o modelo, não envia (e explica).
  await page.getByLabel("Provedor do teste").selectOption({ label: "Provedor da janela de teste" });
  await page.getByLabel("Mensagem", { exact: true }).fill("oi");
  await expect(page.getByRole("button", { name: "Enviar", exact: true })).toBeDisabled();
  await expect(
    page.getByText("Escolha o modelo do teste nas opções acima para enviar."),
  ).toBeVisible();
  await page.getByLabel("Modelo do teste").selectOption({ label: "Eco (teste)" });
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(conversation(page).getByText("eco: oi", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Nova conversa" }).click();

  // O botão "Testar" do editor leva à mesma página.
  await page.goto(`/atendentes/${clara.id}`);
  await page.getByRole("link", { name: "Testar" }).click();
  await expect(page).toHaveURL(new RegExp(`/atendentes/${clara.id}/testar$`));

  // Atendente sem modelo → aviso (409) com link para a seção Modelo do editor.
  await page.goto(`/atendentes/${semModelo.id}/testar`);
  await send(page, "olá");
  const notice = page.getByRole("alert").filter({ hasText: "Este atendente ainda não tem modelo" });
  await expect(notice).toBeVisible();
  if (SCREENS) {
    await setTheme(page, "escuro");
    await send(page, "olá");
    await expect(notice).toBeVisible();
    await shot(page, "task-11-sem-modelo-escuro", 720);
    await setTheme(page, "claro");
    await send(page, "olá");
  }
  await notice.getByRole("link", { name: "Escolher modelo" }).click();
  await expect(page).toHaveURL(new RegExp(`/atendentes/${semModelo.id}#modelo$`));
  await expect(page.getByLabel("Provedor", { exact: true })).toBeVisible();
});

test("lista de modelos do provedor falha → o ID do modelo do teste pode ser digitado", async ({
  page,
}) => {
  await signIn(page);
  // Servidor inexistente (porta fechada): a lista de modelos falha e o turno também.
  const prov = await page.request.post("/api/providers", {
    data: {
      kind: "openai_compatible",
      name: "Servidor fora do ar",
      baseUrl: "http://127.0.0.1:9/v1",
    },
  });
  expect(prov.status()).toBe(201);
  const dora = await createAttendant(page, "Dora Teste");

  await page.goto(`/atendentes/${dora.id}/testar`);
  await page.getByLabel("Provedor do teste").selectOption({ label: "Servidor fora do ar" });
  const modelField = page.getByRole("textbox", { name: "Modelo do teste" });
  await expect(modelField).toBeVisible();
  await expect(modelField).toHaveAttribute("placeholder", "Digite o ID do modelo");
  await modelField.fill("modelo-digitado");
  await send(page, "oi");
  // O turno roda com o ID digitado; o modelo não responde → resposta padrão e aviso de erro.
  await expect(page.getByText(/O modelo não respondeu/)).toBeVisible();
});
