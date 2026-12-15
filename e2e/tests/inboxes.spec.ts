import { expect, type Page, test } from "@playwright/test";
import { signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Cria os próprios atendentes ("Loja" e "Bia") pela API; as caixas
// são criadas pela tela. O banco do E2E é recriado a cada execução, então o slug `loja` está livre.
test.describe.configure({ mode: "serial" });

type Inbox = {
  id: string;
  name: string;
  mode: string;
  status: string;
  attendantId: string | null;
  config: { allowedDomains?: string[]; slug?: string; title?: string };
};

async function createAttendant(page: Page, name: string): Promise<string> {
  const res = await page.request.post("/api/attendants", { data: { name } });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function getInbox(page: Page, id: string): Promise<Inbox> {
  const res = await page.request.get(`/api/inboxes/${id}`);
  expect(res.status()).toBe(200);
  return (await res.json()) as Inbox;
}

const inboxIdFrom = (url: string) => {
  const m = /\/caixas-de-entrada\/([0-9a-f-]{36})$/.exec(url);
  if (!m?.[1]) throw new Error(`URL sem id de caixa: ${url}`);
  return m[1];
};

let lojaId = "";
let widgetId = "";
let paginaId = "";

test("conecta uma caixa Widget com o atendente Loja, cadastra o domínio e copia o trecho", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await signIn(page);
  lojaId = await createAttendant(page, "Loja");

  await page.goto("/caixas-de-entrada");
  await expect(page.getByRole("heading", { name: "Caixas de Entrada", level: 1 })).toBeVisible();
  await expect(page.getByText("Nenhuma caixa de entrada ainda")).toBeVisible();

  await page.getByRole("button", { name: "Conectar caixa de entrada" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Conectar caixa de entrada" });
  await expect(dialog).toBeVisible();
  // WhatsApp QR no próximo plano; os outros canais "Em breve" (desabilitados).
  const whatsapp = dialog.getByRole("button", { name: /WhatsApp \(QR code\)/ });
  await expect(whatsapp).toBeDisabled();
  await expect(whatsapp).toContainText("No próximo plano");
  for (const name of ["Instagram", "E-mail", "Telegram", "WhatsApp oficial", "Z-API", "UAZAPI"]) {
    const option = dialog.getByRole("button", { name: new RegExp(`^${name}`) });
    await expect(option).toBeDisabled();
    await expect(option).toContainText("Em breve");
  }
  await expect(dialog.getByRole("button", { name: /^Evolution/ })).toBeDisabled();

  await dialog.getByRole("button", { name: /^Widget/ }).click();
  await dialog.getByLabel("Nome").fill("Site da loja");
  // Sem atendente no modo bot: aviso bem visível.
  await dialog.getByLabel("Atendente").selectOption({ label: "Sem atendente" });
  await expect(dialog.getByText("Sem atendente, as mensagens ficam sem resposta")).toBeVisible();
  await dialog.getByLabel("Atendente").selectOption({ label: "Loja" });
  await expect(dialog.getByText("Sem atendente, as mensagens ficam sem resposta")).toBeHidden();
  await dialog.getByRole("button", { name: "Criar caixa" }).click();

  await expect(page).toHaveURL(/\/caixas-de-entrada\/[0-9a-f-]{36}$/);
  widgetId = inboxIdFrom(page.url());
  await expect(page.getByRole("heading", { name: "Site da loja", level: 1 })).toBeVisible();
  // Fuso do workspace junto do horário (o setup troca para America/Manaus).
  await expect(page.getByText(/Fuso: America\/Manaus/)).toBeVisible();

  await page.getByLabel("Domínios permitidos", { exact: true }).fill("localhost");
  await page.getByLabel("Domínios permitidos", { exact: true }).press("Enter");
  await expect(page.getByRole("list", { name: "Domínios" }).getByText("localhost")).toBeVisible();
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Caixa salva")).toBeVisible();
  const saved = await getInbox(page, widgetId);
  expect(saved.config.allowedDomains).toEqual(["localhost"]);
  expect(saved.attendantId).toBe(lojaId);

  const snippet = page.getByLabel("Trecho de código");
  await expect(snippet).toContainText("data-botbot-inbox=");
  await page.getByRole("button", { name: "Copiar trecho" }).click();
  await expect(page.getByText("Trecho copiado")).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("/api/public/widget.js");
  expect(copied).toContain("data-botbot-inbox=");

  // Na lista: nome, canal, modo e o atendente pelo nome.
  await page.goto("/caixas-de-entrada");
  const row = page.getByRole("row", { name: /Site da loja/ });
  await expect(row).toContainText("Widget");
  await expect(row).toContainText("Atendente IA");
  await expect(row).toContainText("Loja");
});

test("cria uma Página pública com o slug loja, recusa slug repetido e abre /c/loja", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/caixas-de-entrada");
  await page.getByRole("button", { name: "Conectar caixa de entrada" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Conectar caixa de entrada" });
  await dialog.getByRole("button", { name: /^Página pública/ }).click();
  await dialog.getByLabel("Nome").fill("Página da loja");
  await dialog.getByLabel("Atendente").selectOption({ label: "Loja" });
  await dialog.getByLabel("Endereço").fill("loja");
  await dialog.getByRole("button", { name: "Criar caixa" }).click();

  await expect(page).toHaveURL(/\/caixas-de-entrada\/[0-9a-f-]{36}$/);
  paginaId = inboxIdFrom(page.url());
  await page.getByLabel("Título").fill("Atendimento da Loja");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Caixa salva")).toBeVisible();
  await expect(page.getByText("http://localhost:3200/c/loja")).toBeVisible();

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: "Abrir página" }).click(),
  ]);
  await expect(popup).toHaveURL(/\/c\/loja$/);
  await expect(popup.getByRole("heading", { name: "Atendimento da Loja", level: 1 })).toBeVisible();
  await popup.close();

  // Slug repetido: erro no campo, sem sair do diálogo.
  await page.goto("/caixas-de-entrada");
  await page.getByRole("button", { name: "Conectar caixa de entrada" }).first().click();
  await dialog.getByRole("button", { name: /^Página pública/ }).click();
  await dialog.getByLabel("Nome").fill("Outra página");
  await dialog.getByLabel("Endereço").fill("loja");
  await dialog.getByRole("button", { name: "Criar caixa" }).click();
  await expect(dialog.getByText("Esse endereço já está em uso. Escolha outro.")).toBeVisible();
  await expect(page).toHaveURL(/\/caixas-de-entrada$/);
});

test("muda a caixa da página para o modo humano", async ({ page }) => {
  await signIn(page);
  await page.goto(`/caixas-de-entrada/${paginaId}`);
  await page.getByRole("radio", { name: /Só a equipe/ }).click();
  // Modo humano: sem escolha de atendente.
  await expect(page.getByLabel("Atendente", { exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText("Caixa salva")).toBeVisible();
  const inbox = await getInbox(page, paginaId);
  expect(inbox.mode).toBe("humano");
  expect(inbox.attendantId).toBeNull();

  await page.goto("/caixas-de-entrada");
  await page.getByLabel("Modo").selectOption({ label: "Só a equipe" });
  await expect(page.getByRole("row", { name: /Página da loja/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /Site da loja/ })).toBeHidden();
});

test("liga e desliga a caixa pelo editor do atendente", async ({ page }) => {
  await signIn(page);
  const biaId = await createAttendant(page, "Bia");

  // Loja: a caixa do widget está ligada; a da página (modo humano) aparece desabilitada.
  await page.goto(`/atendentes/${lojaId}#caixas`);
  await expect(page.getByText(/salva na hora/i)).toBeVisible();
  const widget = page.getByRole("switch", { name: "Site da loja" });
  await expect(widget).toBeChecked();
  await expect(page.getByRole("switch", { name: "Página da loja" })).toBeDisabled();
  await expect(page.getByText(/Em modo humano/)).toBeVisible();
  await widget.click();
  await expect(page.getByText("Caixas de entrada salvas")).toBeVisible();
  await expect(widget).not.toBeChecked();
  expect((await getInbox(page, widgetId)).attendantId).toBeNull();
  await widget.click();
  await expect(widget).toBeChecked();
  await expect.poll(async () => (await getInbox(page, widgetId)).attendantId).toBe(lojaId);

  // Bia: a caixa está em uso pela Loja; ligar pede confirmação e tira da Loja.
  await page.goto(`/atendentes/${biaId}#caixas`);
  await expect(page.getByText("Em uso por Loja")).toBeVisible();
  await page.getByRole("switch", { name: "Site da loja" }).click();
  const confirm = page.getByRole("dialog", { name: /Passar “Site da loja” para Bia\?/ });
  await expect(confirm).toContainText("Loja");
  await confirm.getByRole("button", { name: "Passar para Bia" }).click();
  await expect(page.getByRole("switch", { name: "Site da loja" })).toBeChecked();
  await expect.poll(async () => (await getInbox(page, widgetId)).attendantId).toBe(biaId);
});

test("encerra a caixa do widget e deixa tudo só para consulta", async ({ page }) => {
  await signIn(page);
  await page.goto(`/caixas-de-entrada/${widgetId}`);
  await expect(page.getByRole("heading", { name: "Site da loja", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Encerrar", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: /Encerrar “Site da loja”\?/ });
  await confirm.getByRole("button", { name: "Encerrar caixa" }).click();
  await expect(page.getByText("Esta caixa foi encerrada")).toBeVisible();
  expect((await getInbox(page, widgetId)).status).toBe("encerrada");

  // Caixa encerrada: nada editável, nem o atendente nem os domínios.
  await expect(page.getByLabel("Nome", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("Atendente", { exact: true })).toBeDisabled();
  await expect(page.getByLabel("Domínios permitidos", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remover localhost" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Encerrar", exact: true })).toBeHidden();
});
