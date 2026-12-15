import { expect, type Page, test } from "@playwright/test";
import { setTheme, signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Usa o harness do WhatsApp (WHATSAPP_FAKE_SOCKET=1, ver
// e2e/README.md): o serviço tem socket falso, e as rotas /api/test/whatsapp/:id/{scan,inbound}
// fazem o papel do celular (ler o QR) e do contato (mandar mensagem).
test.describe.configure({ mode: "serial" });

/** Pasta das capturas de tela (opcional): `E2E_SCREENS_DIR=/caminho pnpm e2e`. */
const SCREENS = process.env.E2E_SCREENS_DIR;

async function shot(page: Page, name: string, height = 900) {
  if (!SCREENS) return;
  await page.setViewportSize({ width: 1280, height });
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(300); // fim de animações
  await page.screenshot({ path: `${SCREENS}/${name}.png`, caret: "initial", fullPage: true });
  await page.setViewportSize({ width: 1280, height: 720 });
}

type Detail = { id: string; config: { model: Record<string, unknown> } };
type Inbox = { id: string; config: Record<string, unknown> };

const status = (page: Page) => page.getByTestId("whatsapp-status").first();

test("cria a caixa WhatsApp, conecta por QR e por código, configura o público e recebe mensagem", async ({
  page,
}) => {
  await signIn(page);
  if (SCREENS) await setTheme(page, "claro");

  // Atendente com o provedor `fake` (responde "eco: <mensagem>").
  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor do WhatsApp" },
  });
  expect(prov.status()).toBe(201);
  const providerId = ((await prov.json()) as { id: string }).id;
  const created = await page.request.post("/api/attendants", { data: { name: "Zé do Zap" } });
  expect(created.status()).toBe(201);
  const ze = (await created.json()) as Detail;
  const put = await page.request.put(`/api/attendants/${ze.id}`, {
    data: { config: { ...ze.config, model: { ...ze.config.model, providerId, model: "eco" } } },
  });
  expect(put.status()).toBe(200);

  // Criar a caixa pela tela.
  await page.goto("/caixas-de-entrada");
  await page.getByRole("button", { name: "Conectar caixa de entrada" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Conectar caixa de entrada" });
  await dialog.getByRole("button", { name: /WhatsApp \(QR code\)/ }).click();
  await expect(dialog.getByText("Na página da caixa você conecta o número.")).toBeVisible();
  await dialog.getByLabel("Nome").fill("WhatsApp da loja");
  await dialog.getByLabel("Atendente").selectOption({ label: "Zé do Zap" });
  await dialog.getByRole("button", { name: "Criar caixa" }).click();

  await expect(page).toHaveURL(/\/caixas-de-entrada\/[0-9a-f-]{36}$/);
  const inboxId = /([0-9a-f-]{36})$/.exec(page.url())?.[1] ?? "";
  await expect(page.getByRole("heading", { name: "WhatsApp da loja", level: 1 })).toBeVisible();
  await expect(status(page)).toHaveText("Desconectado");
  await expect(page.getByRole("list", { name: "Avisos" })).toContainText("número pessoal");

  // QR code: chega pelo WebSocket e o status vira "Aguardando leitura".
  await page.getByRole("button", { name: "Conectar com QR code" }).click();
  await expect(page.getByRole("img", { name: "QR code para conectar o WhatsApp" })).toBeVisible();
  await expect(status(page)).toHaveText("Aguardando leitura");
  await shot(page, "task-4-whatsapp-qr", 1100);

  // Código: telefone inválido é recusado na tela; válido → código de pareamento.
  await page.getByRole("button", { name: "Conectar com código" }).click();
  await page.getByLabel("Número do WhatsApp").fill("123");
  await page.getByRole("button", { name: "Gerar código" }).click();
  await expect(page.getByText(/DDI e DDD/).first()).toBeVisible();
  await page.getByLabel("Número do WhatsApp").fill("+55 11 98765-4321");
  await page.getByRole("button", { name: "Gerar código" }).click();
  await expect(page.getByRole("status", { name: "Código de pareamento" })).toHaveText("ABCD-1234");
  await shot(page, "task-4-whatsapp-codigo", 1100);

  // "Celular lê o QR" → conectado, com número e nome.
  const scan = await page.request.post(`/api/test/whatsapp/${inboxId}/scan`, {
    data: { phone: "+5511987654321", name: "Loja Teste" },
  });
  expect(scan.status()).toBe(202);
  await expect(status(page)).toHaveText("Conectado");
  const statusBox = page.getByRole("region", { name: "Status do WhatsApp" }).first();
  await expect(statusBox).toContainText("+55 11 98765-4321");
  await expect(statusBox).toContainText("Loja Teste");
  await expect(page.getByRole("button", { name: "Desconectar" })).toBeVisible();

  // Público: só uma lista, com o número da Bruna.
  await page.getByRole("radio", { name: /Só uma lista/ }).click();
  await expect(page.getByText(/Lista vazia: o bot não responde ninguém/)).toBeVisible();
  const allow = page.getByLabel("Números atendidos", { exact: true });
  await allow.fill("+55 11 98888-7777");
  await allow.press("Enter");
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText(/Tudo salvo/)).toBeVisible();
  const saved = (await (await page.request.get(`/api/inboxes/${inboxId}`)).json()) as Inbox;
  expect(saved.config.audience).toBe("lista");
  expect(saved.config.allowList).toEqual(["+5511988887777"]);
  await shot(page, "task-4-whatsapp-conectado", 1500);

  // Mensagem de um contato da lista → conversa nova, respondida pelo bot.
  const inbound = await page.request.post(`/api/test/whatsapp/${inboxId}/inbound`, {
    data: { from: "+5511988887777", text: "Oi, tudo bem?", name: "Bruna do Zap" },
  });
  expect(inbound.status()).toBe(202);
  await page.goto("/conversas");
  await page
    .getByRole("radiogroup", { name: "Filtro" })
    .getByRole("radio", { name: "Todas" })
    .click();
  const item = page
    .getByRole("list", { name: "Conversas" })
    .getByRole("link", { name: /Bruna do Zap/ });
  await expect(item).toBeVisible({ timeout: 30_000 });
  await item.click();
  const thread = page.getByRole("log", { name: "Mensagens" });
  await expect(thread.getByText("Oi, tudo bem?")).toBeVisible();
  await expect(thread.getByText("eco: Oi, tudo bem?")).toBeVisible({ timeout: 30_000 });
  // A resposta sai pelo socket (falso): "Enviando…" some quando o envio termina.
  await expect(thread.getByText("Enviando…")).toHaveCount(0, { timeout: 30_000 });
  await shot(page, "task-4-whatsapp-conversa", 900);

  // Desconectar publica o comando.
  await page.goto(`/caixas-de-entrada/${inboxId}`);
  await page.getByRole("button", { name: "Desconectar" }).click();
  await expect(page.getByText("Desconectando o WhatsApp…")).toBeVisible();
});
