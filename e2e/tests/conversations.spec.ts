import { type Browser, expect, type Page, test } from "@playwright/test";
import { signIn } from "../owner.ts";

// Roda depois do projeto `setup`, com a API e o worker reais e o provedor `fake` (responde
// "eco: <mensagem>"). Cria os próprios dados e, no fim, encerra a caixa e apaga a resposta
// rápida: os specs seguintes (caixas de entrada, modelos) começam sem eles.
test.describe.configure({ mode: "serial" });

const SLUG = "loja-conversas";
const KEYWORD = "quero falar com humano";
const FAREWELL = "Obrigado pelo contato, até logo!";
const HANDOFF = "Vou chamar alguém da equipe para continuar, só um instante.";

/** PNG 1×1 de verdade (a API confere os bytes do tipo). */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

let inboxId = "";
let quickReplyId = "";

type Detail = { id: string; config: Record<string, Record<string, unknown>> };

async function setUp(page: Page) {
  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor das conversas" },
  });
  expect(prov.status()).toBe(201);
  const providerId = ((await prov.json()) as { id: string }).id;

  const created = await page.request.post("/api/attendants", { data: { name: "Ana Conversas" } });
  expect(created.status()).toBe(201);
  const ana = (await created.json()) as Detail;
  const safety = ana.config.safety as Record<string, unknown>;
  const put = await page.request.put(`/api/attendants/${ana.id}`, {
    data: {
      config: {
        ...ana.config,
        model: { ...ana.config.model, providerId, model: "eco" },
        safety: {
          ...safety,
          handoff: { ...(safety.handoff as object), keywords: [KEYWORD] },
          farewellMessage: FAREWELL,
        },
      },
    },
  });
  expect(put.status()).toBe(200);

  const inbox = await page.request.post("/api/inboxes", {
    data: {
      name: "Página das conversas",
      channel: "pagina_publica",
      mode: "bot",
      attendantId: ana.id,
      config: { slug: SLUG, title: "Loja das conversas" },
    },
  });
  expect(inbox.status()).toBe(201);
  inboxId = ((await inbox.json()) as { id: string }).id;
  // Janela de agrupamento curta: o teste não espera os 4 s padrão a cada mensagem.
  const patch = await page.request.patch(`/api/inboxes/${inboxId}`, {
    data: { groupingWindowMs: 1000 },
  });
  expect(patch.status()).toBe(200);

  const qr = await page.request.post("/api/quick-replies", {
    data: { shortcut: "pix", title: "Pagamento", text: "Oi {{nome}}, aceitamos Pix." },
  });
  expect(qr.status()).toBe(201);
  quickReplyId = ((await qr.json()) as { id: string }).id;
}

/** Visitante em outro contexto (outro `localStorage`, sem o cookie do painel). */
async function openVisitor(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`/c/${SLUG}`);
  await expect(page.getByRole("heading", { name: "Loja das conversas", level: 1 })).toBeVisible();
  const input = page.getByLabel("Sua mensagem");
  const log = page.getByRole("log");
  return {
    context,
    log,
    async say(text: string) {
      await input.fill(text);
      await input.press("Enter");
      await expect(log).toContainText(text);
    },
  };
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page);
  if (inboxId) await page.request.post(`/api/inboxes/${inboxId}/close`);
  if (quickReplyId) await page.request.delete(`/api/quick-replies/${quickReplyId}`);
  await page.close();
});

test("conversa em tempo real: bot, passagem, resposta rápida, devolver e encerrar", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  // Notificação do navegador falsa, já permitida: registra o que o painel mostraria.
  await page.addInitScript(() => {
    const shown: { title: string; body?: string }[] = [];
    (window as unknown as { __notes: typeof shown }).__notes = shown;
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      constructor(title: string, opts?: { body?: string }) {
        shown.push({ title, body: opts?.body });
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification });
  });
  await signIn(page);
  await setUp(page);

  await page.goto("/conversas");
  await expect(page.getByRole("heading", { name: "Conversas", level: 1 })).toBeVisible();
  const filters = page.getByRole("radiogroup", { name: "Filtro" });
  await filters.getByRole("radio", { name: "Com o bot" }).click();
  await expect(page.getByText("Nenhuma conversa com o bot")).toBeVisible();

  // 1. O visitante escreve: a conversa aparece em "Com o bot" e o bot responde ao visitante.
  const visitor = await openVisitor(browser);
  await visitor.say("Oi, qual o frete?");
  await expect(visitor.log).toContainText("eco:", { timeout: 20_000 });

  const list = page.getByRole("list", { name: "Conversas" });
  const item = list.getByRole("link", { name: /Visitante/ });
  await expect(item).toBeVisible();
  await expect(item).toContainText("Página das conversas");
  await item.click();

  const thread = page.getByRole("log", { name: "Mensagens" });
  await expect(thread).toContainText("Oi, qual o frete?");
  await expect(thread).toContainText("eco:");
  // Passos do bot: recolhidos; ao abrir, carregam (o provedor falso não usa ferramentas).
  await thread.getByRole("button", { name: "Passos do atendente" }).first().click();
  await expect(thread.getByText("Respondeu sem usar ferramentas")).toBeVisible();

  // Digitar numa conversa com o bot avisa que enviar assume.
  const composer = page.getByLabel("Mensagem", { exact: true });
  await composer.fill("oi");
  await expect(page.getByText("Ao enviar, você assume a conversa")).toBeVisible();
  await composer.fill("");

  // 2. Palavra-chave → "Para responder", contador no menu e notificação.
  await visitor.say(KEYWORD);
  await expect(visitor.log).toContainText(HANDOFF, { timeout: 20_000 });
  const header = page.getByRole("region", { name: "Conversa aberta" });
  await expect(header.getByText("Com a equipe", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Devolver ao bot" })).toBeVisible();
  await filters.getByRole("radio", { name: "Para responder" }).click();
  await expect(item).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Menu principal" })
      .getByRole("link", { name: /Conversas/ }),
  ).toContainText("1");
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __notes: unknown[] }).__notes.length))
    .toBe(1);

  // 3. Ficha do contato: dá nome ao visitante.
  await page.getByRole("button", { name: "Ficha do contato" }).click();
  const sheet = page.getByRole("dialog", { name: "Ficha do contato" });
  await sheet.getByLabel("Nome").fill("Maria Souza");
  await sheet.getByLabel("Notas").fill("Pediu o frete para Campinas.");
  await sheet.getByRole("button", { name: "Salvar" }).click();
  await expect(page.getByText("Contato salvo")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(header).toContainText("Maria Souza");

  // 4. `/pix` abre as respostas rápidas, preenchidas com o nome. O 1º envio falha → Tentar de novo.
  await composer.fill("/pi");
  const menu = page.getByRole("listbox", { name: "Respostas rápidas" });
  await menu.getByRole("option", { name: /Pagamento/ }).click();
  await expect(composer).toHaveValue("Oi Maria, aceitamos Pix.");
  let failOnce = true;
  await page.route(`**/api/conversations/*/messages`, async (route) => {
    if (failOnce && route.request().method() === "POST") {
      failOnce = false;
      await route.fulfill({ status: 503, body: "{}" });
      return;
    }
    await route.fallback();
  });
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(thread.getByText("Não foi enviada")).toBeVisible();
  await thread.getByRole("button", { name: "Tentar de novo" }).click();
  await expect(visitor.log).toContainText("Oi Maria, aceitamos Pix.", { timeout: 20_000 });
  await expect(thread.getByText("Não foi enviada")).toHaveCount(0);
  await page.unroute(`**/api/conversations/*/messages`);

  // 5. Anexo e emoji.
  await page.getByLabel("Anexar arquivo").setInputFiles({
    name: "comprovante.png",
    mimeType: "image/png",
    buffer: PNG,
  });
  await expect(page.getByText("comprovante.png")).toBeVisible();
  await composer.fill("Segue o comprovante ");
  await page.getByRole("button", { name: "Emoji" }).click();
  await page.getByRole("button", { name: "👍" }).click();
  await expect(composer).toHaveValue("Segue o comprovante 👍");
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await expect(visitor.log).toContainText("Segue o comprovante 👍", { timeout: 20_000 });
  await expect(thread.getByRole("img", { name: "comprovante.png" })).toBeVisible();

  // 6. Devolver ao bot: a próxima mensagem do visitante é respondida pelo bot.
  await page.getByRole("button", { name: "Devolver ao bot" }).click();
  await expect(header.getByText("Com o bot", { exact: true })).toBeVisible();
  await visitor.say("e o prazo de entrega?");
  await expect(visitor.log).toContainText("eco: e o prazo de entrega?", { timeout: 20_000 });

  // 7. Encerrar (com confirmação) → o visitante recebe a despedida.
  await page.getByRole("button", { name: "Encerrar", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Encerrar a conversa?" });
  await expect(confirm).toContainText(FAREWELL);
  await confirm.getByRole("button", { name: "Encerrar conversa" }).click();
  await expect(visitor.log).toContainText(FAREWELL, { timeout: 20_000 });
  await expect(header.getByText("Encerrada", { exact: true })).toBeVisible();
  await expect(page.getByText("Esta conversa foi encerrada.")).toBeVisible();

  await visitor.context.close();
});

test("clique na notificação troca a conversa aberta e falha de envio não vaza para outra", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  // Notificação falsa que guarda as instâncias, para o teste "clicar" nela.
  await page.addInitScript(() => {
    const shown: { title: string; onclick: (() => void) | null }[] = [];
    (window as unknown as { __notes: typeof shown }).__notes = shown;
    class FakeNotification {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: (() => void) | null = null;
      readonly title: string;
      constructor(title: string) {
        this.title = title;
        shown.push(this);
      }
      close() {}
    }
    Object.defineProperty(window, "Notification", { value: FakeNotification });
  });
  await signIn(page);
  await page.goto("/conversas");
  await page
    .getByRole("radiogroup", { name: "Filtro" })
    .getByRole("radio", { name: "Todas" })
    .click();

  const x = await openVisitor(browser);
  await x.say("Sou o visitante X");
  await expect(x.log).toContainText("eco: Sou o visitante X", { timeout: 20_000 });
  const y = await openVisitor(browser);
  await y.say("Sou o visitante Y");
  await expect(y.log).toContainText("eco: Sou o visitante Y", { timeout: 20_000 });

  const list = page.getByRole("list", { name: "Conversas" });
  const itemX = list.getByRole("link").filter({ hasText: "Sou o visitante X" });
  await itemX.click();
  const thread = page.getByRole("log", { name: "Mensagens" });
  await expect(thread).toContainText("Sou o visitante X");

  // M1: a passagem de Y gera a notificação; o clique (router.push para /conversas?c=Y) abre Y.
  const before = await page.evaluate(
    () => (window as unknown as { __notes: unknown[] }).__notes.length,
  );
  await y.say(KEYWORD);
  await expect(y.log).toContainText(HANDOFF, { timeout: 20_000 });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __notes: unknown[] }).__notes.length))
    .toBeGreaterThan(before);
  await page.evaluate(() =>
    (window as unknown as { __notes: { onclick: (() => void) | null }[] }).__notes
      .at(-1)
      ?.onclick?.(),
  );
  await expect(thread).toContainText("Sou o visitante Y");
  await expect(thread).not.toContainText("Sou o visitante X");

  // M2: o envio em Y falha depois que a pessoa já abriu X → nada de "Não foi enviada" em X.
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let failed!: () => void;
  const done = new Promise<void>((resolve) => {
    failed = resolve;
  });
  await page.route("**/api/conversations/*/messages", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await gate;
    await route.fulfill({ status: 503, body: "{}" });
    failed();
  });
  await page.getByLabel("Mensagem", { exact: true }).fill("Esta vai falhar");
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  await itemX.click();
  await expect(thread).toContainText("Sou o visitante X");
  release();
  await done;
  await page.waitForTimeout(500);
  await expect(thread.getByText("Não foi enviada")).toHaveCount(0);
  await expect(thread).not.toContainText("Esta vai falhar");
  await page.unroute("**/api/conversations/*/messages");

  await x.context.close();
  await y.context.close();
});
