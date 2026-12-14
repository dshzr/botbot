import { expect, test } from "@playwright/test";
import { signIn } from "../owner.ts";

// Roda depois do projeto `setup`. Cria os próprios dados (provedor `fake`, FAQ e atendente
// com nomes únicos); worker e embedder `fake` vêm do ambiente de E2E.
test.describe.configure({ mode: "serial" });

type Detail = { id: string; config: { model: Record<string, unknown> } };

test("liga o FAQ ao atendente, vê o trecho usado no teste e troca o modelo de embeddings", async ({
  page,
}) => {
  await signIn(page);

  const prov = await page.request.post("/api/providers", {
    data: { kind: "fake", name: "Provedor do FAQ no atendente" },
  });
  expect(prov.status()).toBe(201);
  const providerId = ((await prov.json()) as { id: string }).id;

  const created = await page.request.post("/api/attendants", { data: { name: "Fabi do FAQ" } });
  expect(created.status()).toBe(201);
  const fabi = (await created.json()) as Detail;
  const put = await page.request.put(`/api/attendants/${fabi.id}`, {
    data: {
      config: { ...fabi.config, model: { ...fabi.config.model, providerId, model: "eco" } },
    },
  });
  expect(put.status()).toBe(200);

  const faqRes = await page.request.post("/api/faqs", { data: { name: "Loja do atendente" } });
  expect(faqRes.status()).toBe(201);
  const faqId = ((await faqRes.json()) as { id: string }).id;
  const entry = await page.request.post(`/api/faqs/${faqId}/entries`, {
    data: {
      question: "Vocês aceitam Pix?",
      variations: ["pode pagar com pix"],
      answer: "Sim, aceitamos Pix.",
    },
  });
  expect(entry.status()).toBe(201);
  // O worker indexa a pergunta em segundo plano.
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get("/api/workspace/embedding")).json()) as {
            status: { pendente: number };
          }
        ).status.pendente,
      { timeout: 30_000 },
    )
    .toBe(0);

  try {
    // Seção Conhecimento: marca o FAQ e salva.
    await page.goto(`/atendentes/${fabi.id}`);
    await page.getByRole("button", { name: "Conhecimento" }).click();
    await expect(page.getByText("1 pergunta · 0 fontes")).toBeVisible();
    await page.getByRole("checkbox", { name: "Loja do atendente" }).click();
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText(/Tudo salvo/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Gerenciar FAQs" })).toBeVisible();

    // Janela de teste: a resposta sai e o painel mostra o trecho usado.
    await page.goto(`/atendentes/${fabi.id}/testar`);
    await page.getByLabel("Mensagem", { exact: true }).fill("aceita pix?");
    await page.getByRole("button", { name: "Enviar", exact: true }).click();
    await expect(page.getByRole("log", { name: "Conversa" }).getByText(/^eco:/)).toBeVisible();
    const steps = page.getByRole("complementary", { name: "Passos do atendente" });
    await expect(steps.getByText("Trechos do FAQ")).toBeVisible();
    await expect(steps).toContainText("Sim, aceitamos Pix.");

    // Embeddings: trocar o modelo reindexa até tudo ficar pronto.
    await page.goto("/configuracoes");
    await page.getByRole("link", { name: /Embeddings/ }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Embeddings" })).toBeVisible();
    await page
      .getByLabel("Onde gerar")
      .selectOption({ label: "Provedor do FAQ no atendente (fake)" });
    await page.getByLabel("Modelo", { exact: true }).fill("fake-outro-modelo");
    await page.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect(page.getByText("Embeddings salvos.")).toBeVisible();
    await expect(page.getByText("Tudo pronto.")).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByRole("progressbar", { name: "Progresso da reindexação" }),
    ).toHaveAttribute("aria-valuenow", "100");
  } finally {
    // O faq.spec espera começar sem nenhum FAQ no workspace.
    await page.request.delete(`/api/faqs/${faqId}`);
  }
});
