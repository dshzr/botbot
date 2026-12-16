import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, type Page, test } from "@playwright/test";
import { setTheme, signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Cria os próprios dados: um servidor HTTP de teste (a "API da
// loja"), o provedor `fake` e um atendente com nome único.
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

/** "API da loja": GET /pedidos/<n> → status do pedido; confere o cabeçalho secreto. */
let server: Server;
let baseUrl = "";
const TOKEN = "token-de-teste-e2e-9876";

test.beforeAll(async () => {
  server = createServer((req, res) => {
    const match = /^\/pedidos\/([^/?]+)/.exec(req.url ?? "");
    if (!match) {
      res.writeHead(404).end();
      return;
    }
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" }).end('{"erro":"sem token"}');
      return;
    }
    res
      .writeHead(200, { "content-type": "application/json" })
      .end(
        JSON.stringify({ pedido: decodeURIComponent(match[1] ?? ""), status: "Saiu para entrega" }),
      );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

type Detail = { id: string; config: { model: Record<string, unknown> } };

test("cria a ferramenta HTTP, testa, liga no atendente e usa na janela de teste", async ({
  page,
}) => {
  await signIn(page);
  if (SCREENS) await setTheme(page, "claro");

  // Lista vazia → Nova ferramenta → Ferramenta HTTP.
  await page.goto("/conectores");
  await expect(page.getByRole("heading", { level: 1, name: "Conectores" })).toBeVisible();
  await expect(page.getByText("Nenhum conector ainda")).toBeVisible();
  await shot(page, "task-5-conectores-vazio", 720);
  await page.getByRole("button", { name: "Criar ferramenta" }).click();
  await page.getByRole("link", { name: /Ferramenta HTTP/ }).click();
  await expect(page).toHaveURL(/\/conectores\/novo\?tipo=http$/);

  // Formulário: nome, ferramenta "pedido", URL com variável (o domínio entra sozinho),
  // cabeçalho secreto e o parâmetro.
  await page.getByLabel("Nome", { exact: true }).fill("API da loja");
  await page.getByLabel("Nome da ferramenta").fill("pedido");
  await page
    .getByLabel("Descrição para o modelo")
    .fill("Consulta o status de um pedido pelo número.");
  await page.getByLabel("URL", { exact: true }).fill(`${baseUrl}/pedidos/{{pedido}}`);
  await page.getByLabel("URL", { exact: true }).blur();
  await expect(page.getByText("127.0.0.1", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Adicionar cabeçalho" }).click();
  await page.getByLabel("Nome do cabeçalho 1").fill("Authorization");
  await page.getByRole("checkbox", { name: "Secreto" }).click();
  await page.getByLabel("Valor do cabeçalho 1").fill(`Bearer ${TOKEN}`);

  await page.getByRole("button", { name: "Adicionar parâmetro" }).click();
  await page.getByLabel("Nome do parâmetro 1").fill("pedido");
  await page.getByLabel("Descrição do parâmetro 1").fill("Número do pedido");
  await shot(page, "task-5-ferramenta-http-nova", 1400);

  await page.getByRole("button", { name: "Criar", exact: true }).click();
  await expect(page.getByText("Conector criado")).toBeVisible();
  await expect(page).toHaveURL(/\/conectores\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1, name: "API da loja" })).toBeVisible();

  // O segredo nunca volta: só a prévia, com o botão Trocar.
  await expect(page.getByText("Valor salvo:")).toBeAttached();
  await expect(page.getByRole("button", { name: "Trocar" })).toBeVisible();
  await expect(page.locator("body")).not.toContainText(TOKEN);

  // Testar com o argumento de exemplo trocado pelo número do pedido.
  await page.getByLabel("Argumentos do teste").fill('{"pedido": "123"}');
  await page.getByRole("button", { name: "Testar", exact: true }).click();
  const result = page.getByRole("region", { name: "Testar pedido" });
  await expect(result.getByText("Funcionou")).toBeVisible();
  await expect(result.getByText("Status 200")).toBeVisible();
  await expect(result).toContainText("Saiu para entrega");
  await shot(page, "task-5-ferramenta-http-testada", 1500);

  // Lista mostra o conector.
  await page.goto("/conectores");
  await expect(page.getByRole("link", { name: /API da loja/ })).toContainText("1 ferramenta");
  await shot(page, "task-5-conectores-lista", 720);

  // Atendente com o provedor `fake`, marcando a ferramenta na seção Ferramentas.
  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor dos conectores" },
  });
  expect(prov.status()).toBe(201);
  const providerId = ((await prov.json()) as { id: string }).id;
  const created = await page.request.post("/api/attendants", { data: { name: "Lia da Loja" } });
  expect(created.status()).toBe(201);
  const lia = (await created.json()) as Detail;
  const put = await page.request.put(`/api/attendants/${lia.id}`, {
    data: { config: { ...lia.config, model: { ...lia.config.model, providerId, model: "eco" } } },
  });
  expect(put.status()).toBe(200);

  await page.goto(`/atendentes/${lia.id}`);
  await page.getByRole("button", { name: "Ferramentas" }).click();
  await page.getByRole("checkbox", { name: "pedido" }).click();
  await shot(page, "task-5-atendente-ferramentas", 900);
  await page.getByRole("button", { name: "Salvar", exact: true }).click();
  await expect(page.getByText(/Tudo salvo/)).toBeVisible();

  // Janela de teste: o modelo vê a ferramenta como `<conector>__<ferramenta>` ("API da loja" →
  // `api_da_loja__pedido`); o modelo falso a chama e o passo aparece com a saída da API.
  await page.goto(`/atendentes/${lia.id}/testar`);
  await page
    .getByLabel("Mensagem", { exact: true })
    .fill('#ferramenta:api_da_loja__pedido {"pedido":"123"}');
  await page.getByRole("button", { name: "Enviar", exact: true }).click();
  const steps = page.getByRole("complementary", { name: "Passos do atendente" });
  await expect(steps.getByText(/api_da_loja__pedido/).first()).toBeVisible();
  await steps.getByText("Entrada e saída").first().click();
  await expect(steps).toContainText("Saiu para entrega");
  await expect(page.getByRole("log", { name: "Conversa" }).getByText(/^eco:/)).toBeVisible();
  await shot(page, "task-5-janela-de-teste", 900);
});
