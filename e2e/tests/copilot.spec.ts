import { expect, type Page, test } from "@playwright/test";
import { setTheme, signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Usa o provedor `fake` roteirizado (só com NODE_ENV=test):
// `#ferramenta:<nome> {json}` na mensagem do dono faz o modelo chamar a ferramenta; depois do
// resultado ele responde "eco: <mensagem>". O JSON tem de ser plano (o roteiro corta no 1º `}`).
test.describe.configure({ mode: "serial" });

/** Pasta das capturas de tela (opcional): `E2E_SCREENS_DIR=/caminho pnpm e2e`. */
const SCREENS = process.env.E2E_SCREENS_DIR;

async function shot(page: Page, name: string, height = 900) {
  await page.setViewportSize({ width: 1280, height });
  await page.waitForTimeout(400); // fim de animações
  await page.screenshot({ path: `${SCREENS}/${name}.png`, caret: "initial" });
  await page.setViewportSize({ width: 1280, height: 720 });
}

const PROVIDER = "Copiloto falso";
const chat = (page: Page) => page.getByRole("log", { name: "Conversa com o Copiloto" });
const working = (page: Page) => chat(page).getByRole("status", { name: "Copiloto trabalhando" });

async function send(page: Page, text: string) {
  await page.getByLabel("Mensagem para o Copiloto").fill(text);
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
}

async function newThread(page: Page) {
  await page.getByRole("button", { name: "Nova conversa" }).click();
  await expect(page.getByText("O que vamos montar hoje?")).toBeVisible();
  await page.getByLabel("Provedor do Copiloto").selectOption({ label: PROVIDER });
  await expect(page.getByLabel("Modelo do Copiloto")).toHaveValue("eco");
}

async function idle(page: Page) {
  await expect(working(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Enviar", exact: true })).toBeVisible();
}

test("Copiloto: ativa, monta com cartões de ação, confirma, pergunta, pede segredo e desativa", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);

  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: PROVIDER },
  });
  expect(prov.status()).toBe(201);

  // Conector HTTP sem segredo: o Copiloto pede o segredo ao dono num campo seguro.
  const conn = await page.request.post("/api/connectors", {
    data: { kind: "http", name: "Sistema de pedidos", tools: [] },
  });
  expect(conn.status()).toBe(201);
  const connBody = (await conn.json()) as { id?: string; connector?: { id: string } };
  const connectorId = connBody.connector?.id ?? connBody.id;
  expect(connectorId).toBeTruthy();

  // Aba só do dono, desligada por padrão → cartão "Ativar Copiloto".
  await page.getByRole("link", { name: "Copiloto" }).first().click();
  await expect(page).toHaveURL(/\/copiloto$/);
  await expect(page.getByRole("heading", { name: "Ativar Copiloto" })).toBeVisible();
  if (SCREENS) await shot(page, "copiloto-ativar");
  await page.getByRole("button", { name: "Autorizar" }).click();
  await expect(page.getByText("O que vamos montar hoje?")).toBeVisible();
  await expect(page.getByText("Nenhuma conversa ainda. Mande o primeiro pedido.")).toBeVisible();

  // Provedor e modelo.
  await page.getByLabel("Provedor do Copiloto").selectOption({ label: PROVIDER });
  await expect(page.getByLabel("Modelo do Copiloto")).toHaveValue("eco");

  // 1) Pedido com anexo TXT → cria o atendente; cartão de ação com link para o item.
  await page.getByLabel("Arquivos para anexar").setInputFiles({
    name: "cardapio.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Calabresa R$ 40\nMarguerita R$ 38\n"),
  });
  await expect(page.getByRole("list", { name: "Anexos" })).toContainText("cardapio.txt");
  await send(
    page,
    'crie um atendente de pizzaria #ferramenta:criar_atendente {"nome":"Pizzaria Copiloto","instrucoes":"Atenda pedidos de pizza."}',
  );
  const criar = chat(page).getByRole("listitem", { name: "Criar atendente: Feito" });
  await expect(criar).toBeVisible();
  await expect(criar.getByRole("link", { name: "Abrir" })).toHaveAttribute(
    "href",
    /^\/atendentes\/[0-9a-f-]{36}$/,
  );
  await expect(chat(page).getByText(/^eco: crie um atendente de pizzaria/)).toBeVisible();
  await expect(chat(page).getByRole("list", { name: "Anexos" })).toContainText("cardapio.txt");
  await idle(page);
  // A conversa ganhou o título do primeiro pedido.
  await expect(page.getByRole("navigation", { name: "Conversas do Copiloto" })).toContainText(
    "crie um atendente de pizzaria",
  );
  const href = await criar.getByRole("link", { name: "Abrir" }).getAttribute("href");
  const attendantId = href?.split("/").pop() ?? "";

  // 2) FAQ e caixa de entrada para o atendente.
  await send(page, 'agora a FAQ #ferramenta:criar_faq {"nome":"FAQ da Pizzaria Copiloto"}');
  await expect(chat(page).getByRole("listitem", { name: "Criar faq: Feito" })).toBeVisible();
  await idle(page);
  await send(
    page,
    `e a caixa #ferramenta:criar_caixa {"nome":"Site da Pizzaria","canal":"widget","atendenteId":"${attendantId}"}`,
  );
  await expect(chat(page).getByRole("listitem", { name: "Criar caixa: Feito" })).toBeVisible();
  await idle(page);
  if (SCREENS) {
    await shot(page, "copiloto-acoes-claro");
    await setTheme(page, "escuro");
    await expect(chat(page).getByRole("listitem", { name: "Criar caixa: Feito" })).toBeVisible();
    await shot(page, "copiloto-acoes-escuro");
    await setTheme(page, "claro");
  }

  // Daqui em diante, uma conversa por pausa: o modelo falso só lê texto, e depois de uma pausa
  // (mensagem do Copiloto vazia) o histórico junta o pedido antigo com a resposta; ele acha o
  // mesmo `#ferramenta` e pausa de novo. Por isso não se espera "fim limpo" depois de responder.

  // 3a) Ação destrutiva → cartão de confirmação; Cancelar mantém o atendente.
  await newThread(page);
  await send(
    page,
    `apague #ferramenta:apagar_atendente {"id":"${attendantId}","nome":"Pizzaria Copiloto"}`,
  );
  let confirm = chat(page).getByRole("region", { name: "Confirmar ação" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("Confirma esta ação?");
  await expect(confirm).toContainText("Pizzaria Copiloto");
  if (SCREENS) await shot(page, "copiloto-confirmar");
  await confirm.getByRole("button", { name: "Cancelar" }).click();
  await expect(
    chat(page)
      .getByText(/^Ação cancelada: /)
      .first(),
  ).toBeVisible();
  await idle(page);
  expect((await page.request.get(`/api/attendants/${attendantId}`)).status()).toBe(200);

  // 3b) Confirmar apaga de fato (num atendente descartável).
  const temp = await page.request.post("/api/attendants", { data: { name: "Descartável" } });
  expect(temp.status()).toBe(201);
  const tempId = ((await temp.json()) as { id: string }).id;
  await newThread(page);
  await send(page, `apague #ferramenta:apagar_atendente {"id":"${tempId}","nome":"Descartável"}`);
  confirm = chat(page).getByRole("region", { name: "Confirmar ação" }).first();
  await confirm.getByRole("button", { name: "Confirmar" }).click();
  await expect(
    chat(page)
      .getByText(/^Você confirmou: /)
      .first(),
  ).toBeVisible();
  await expect(
    chat(page).getByRole("listitem", { name: "Apagar atendente: Feito" }).first(),
  ).toBeVisible();
  await idle(page);
  expect((await page.request.get(`/api/attendants/${tempId}`)).status()).toBe(404);

  // 4) Pergunta ao dono com opções.
  await newThread(page);
  await send(
    page,
    'qual horário? #ferramenta:perguntar_ao_dono {"pergunta":"Qual o horário de funcionamento?"}',
  );
  const question = chat(page).getByRole("region", { name: "Pergunta do Copiloto" }).first();
  await expect(question).toContainText("Qual o horário de funcionamento?");
  if (SCREENS) await shot(page, "copiloto-pergunta");
  await question.getByLabel("Sua resposta").fill("Das 18h às 23h");
  await question.getByRole("button", { name: "Responder", exact: true }).click();
  await expect(chat(page).getByText("Das 18h às 23h", { exact: true })).toBeVisible();
  await expect(
    chat(page)
      .getByText(/^Você respondeu: /)
      .first(),
  ).toBeVisible();
  await idle(page);

  // 5) Segredo: campo seguro, o valor vai direto para o conector (nunca para o chat).
  await newThread(page);
  await send(
    page,
    `preciso da chave #ferramenta:pedir_segredo {"connectorId":"${connectorId}","nome":"API_KEY","rotulo":"Chave da API de pedidos"}`,
  );
  const secret = chat(page).getByRole("region", { name: "Preencher segredo" }).first();
  await expect(secret).toContainText("Sistema de pedidos");
  const field = secret.getByLabel("Chave da API de pedidos");
  await expect(field).toHaveAttribute("type", "password");
  if (SCREENS) await shot(page, "copiloto-segredo");
  await field.fill("valor-de-teste-123");
  await secret.getByRole("button", { name: "Salvar com segurança" }).click();
  await expect(
    chat(page)
      .getByText(/^Segredo preenchido: /)
      .first(),
  ).toBeVisible();
  await idle(page);
  await expect(page.locator("body")).not.toContainText("valor-de-teste-123");
  const saved = await page.request.get(`/api/connectors/${connectorId}`);
  const savedText = await saved.text();
  expect(savedText).toContain("API_KEY");
  expect(savedText).not.toContain("valor-de-teste-123");

  // Recarregar mantém a conversa (vem do servidor) e a lista tem as 5 conversas.
  await page.reload();
  await expect(
    chat(page)
      .getByText(/^Segredo preenchido: /)
      .first(),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Conversas do Copiloto" }).getByRole("listitem"),
  ).toHaveCount(5);

  if (SCREENS) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SCREENS}/copiloto-celular.png`, caret: "initial" });
    await page.setViewportSize({ width: 1280, height: 720 });
  }

  // 6) Desativar → volta o cartão de ativação.
  await page.getByRole("button", { name: "Desativar" }).click();
  await page
    .getByRole("dialog", { name: "Desativar o Copiloto?" })
    .getByRole("button", { name: "Desativar" })
    .click();
  await expect(page.getByRole("heading", { name: "Ativar Copiloto" })).toBeVisible();
  const status = await page.request.get("/api/copilot/status");
  expect(((await status.json()) as { enabled: boolean }).enabled).toBe(false);
});
