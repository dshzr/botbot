import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "../owner.ts";

// Roda depois do projeto `setup` (e de `conversations.spec.ts`, que apaga o `/pix` dele no fim).
// As respostas rápidas são criadas pela tela; a caixa e a conversa do passo do composer, pela API e
// pela página pública. No fim, a caixa é encerrada e as respostas que sobrarem são apagadas.
test.describe.configure({ mode: "serial" });

const SLUG = "loja-modelos";

type QuickReply = { id: string; shortcut: string; title: string; text: string };

let inboxId = "";

async function listQuickReplies(page: Page): Promise<QuickReply[]> {
  const res = await page.request.get("/api/quick-replies");
  expect(res.status()).toBe(200);
  return (await res.json()) as QuickReply[];
}

/** Caixa em modo humano: a mensagem do visitante cai direto em "Para responder". */
async function conversationForComposer(page: Page, browser: Browser) {
  const inbox = await page.request.post("/api/inboxes", {
    data: {
      name: "Página dos modelos",
      channel: "pagina_publica",
      mode: "humano",
      attendantId: null,
      config: { slug: SLUG, title: "Loja dos modelos" },
    },
  });
  expect(inbox.status()).toBe(201);
  inboxId = ((await inbox.json()) as { id: string }).id;
  const patch = await page.request.patch(`/api/inboxes/${inboxId}`, {
    data: { groupingWindowMs: 1000 },
  });
  expect(patch.status()).toBe(200);

  const context = await browser.newContext();
  const visitor = await context.newPage();
  await visitor.goto(`/c/${SLUG}`);
  await expect(visitor.getByRole("heading", { name: "Loja dos modelos", level: 1 })).toBeVisible();
  await visitor.getByLabel("Sua mensagem").fill("Vocês aceitam Pix?");
  await visitor.getByLabel("Sua mensagem").press("Enter");
  await expect(visitor.getByRole("log")).toContainText("Vocês aceitam Pix?");
  return context;
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page);
  if (inboxId) await page.request.post(`/api/inboxes/${inboxId}/close`);
  for (const q of await listQuickReplies(page)) {
    await page.request.delete(`/api/quick-replies/${q.id}`);
  }
  await page.close();
});

test("cria, recusa atalho repetido, edita, usa no composer e exclui respostas rápidas", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto("/modelos");
  await expect(page.getByRole("heading", { name: "Modelos", level: 1 })).toBeVisible();

  // Aba de templates do WhatsApp: existe, mas desabilitada.
  const tabs = page.getByRole("tablist", { name: "Tipo de modelo" });
  await expect(tabs.getByRole("tab", { name: /Respostas rápidas/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const templates = tabs.getByRole("tab", { name: /Templates de WhatsApp/ });
  await expect(templates).toBeDisabled();
  await expect(templates).toContainText("Disponível com o WhatsApp oficial");

  // Vazio, com chamada para criar.
  await expect(page.getByText("Nenhuma resposta rápida ainda")).toBeVisible();

  // 1. Cria `/pix` (com "/" e maiúsculas: a API normaliza) e vê a prévia com o nome de exemplo.
  await page.getByRole("button", { name: "Nova resposta rápida" }).first().click();
  let dialog = page.getByRole("dialog", { name: "Nova resposta rápida" });
  await dialog.getByLabel("Atalho").fill("/PIX");
  await dialog.getByLabel("Título").fill("Pagamento");
  await dialog.getByLabel("Texto").fill("Oi {{nome}}, aceitamos Pix.");
  await expect(dialog.getByText("Oi Maria, aceitamos Pix.")).toBeVisible();
  await dialog.getByRole("button", { name: "Criar" }).click();
  await expect(dialog).toBeHidden();

  const list = page.getByRole("list", { name: "Respostas rápidas" });
  const pix = list.getByRole("listitem").filter({ hasText: "/pix" });
  await expect(pix).toContainText("Pagamento");
  await expect(pix).toContainText("Oi Maria, aceitamos Pix.");
  await expect(page.getByText("Nenhuma resposta rápida ainda")).toHaveCount(0);

  // 2. Atalho repetido: erro no campo e nada duplicado.
  await page.getByRole("button", { name: "Nova resposta rápida" }).first().click();
  dialog = page.getByRole("dialog", { name: "Nova resposta rápida" });
  await dialog.getByLabel("Atalho").fill("pix");
  await dialog.getByLabel("Título").fill("Outro Pix");
  await dialog.getByLabel("Texto").fill("Pix de novo.");
  await dialog.getByRole("button", { name: "Criar" }).click();
  await expect(dialog.getByText("Esse atalho já está em uso")).toBeVisible();
  await expect(dialog.getByLabel("Atalho")).toHaveAttribute("aria-invalid", "true");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  expect((await listQuickReplies(page)).map((q) => q.shortcut)).toEqual(["pix"]);

  // 3. Edita: título e texto com o nome completo.
  await pix.getByRole("button", { name: "Editar /pix" }).click();
  dialog = page.getByRole("dialog", { name: "Editar resposta rápida" });
  await expect(dialog.getByLabel("Atalho")).toHaveValue("pix");
  await dialog.getByLabel("Título").fill("Pagamento por Pix");
  await dialog.getByLabel("Texto").fill("Olá {{nome_completo}}, aceitamos Pix.");
  await dialog.getByRole("button", { name: "Salvar" }).click();
  await expect(dialog).toBeHidden();
  await expect(pix).toContainText("Pagamento por Pix");
  await expect(pix).toContainText("Olá Maria Silva, aceitamos Pix.");

  // 4. A resposta aparece no menu "/" do composer da tela de conversas.
  const visitor = await conversationForComposer(page, browser);
  await page.goto("/conversas");
  await page
    .getByRole("radiogroup", { name: "Filtro" })
    .getByRole("radio", { name: "Para responder" })
    .click();
  const item = page.getByRole("list", { name: "Conversas" }).getByRole("link", {
    name: /Página dos modelos/,
  });
  await expect(item).toBeVisible({ timeout: 20_000 });
  await item.click();
  const composer = page.getByLabel("Mensagem", { exact: true });
  await composer.fill("/pi");
  await expect(
    page
      .getByRole("listbox", { name: "Respostas rápidas" })
      .getByRole("option", { name: /Pagamento por Pix/ }),
  ).toBeVisible();
  await composer.fill("");
  await visitor.close();

  // 5. Exclui com confirmação: volta o vazio, sem recarregar.
  await page.goto("/modelos");
  await pix.getByRole("button", { name: "Excluir /pix" }).click();
  const confirm = page.getByRole("dialog", { name: "Excluir /pix?" });
  await confirm.getByRole("button", { name: "Excluir", exact: true }).click();
  await expect(confirm).toBeHidden();
  await expect(page.getByText("Nenhuma resposta rápida ainda")).toBeVisible();
  expect(await listQuickReplies(page)).toEqual([]);
});
