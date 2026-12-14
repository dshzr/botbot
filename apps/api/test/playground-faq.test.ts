import { scoped } from "@botbot/db";
import { createEmbedder, type Embedder } from "@botbot/knowledge";
import type { InjectOptions } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

const fake = createEmbedder(
  {
    kind: "provider",
    provider: { id: "p", workspaceId: "w", kind: "fake", baseUrl: null, secret: null },
    model: "bge-m3",
  },
  { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" },
);
let current: Embedder = fake;
const embedderFor = vi.fn(async () => current);

const s = useTestServer({}, { embedderFor });
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

// biome-ignore lint/suspicious/noExplicitAny: payloads SSE de teste, lidos campo a campo
type SseEvent = { event: string; data: any };
function parseSse(body: string): SseEvent[] {
  return body
    .split("\n\n")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(":"))
    .map((chunk) => {
      const lines = chunk.split("\n");
      const event = lines.find((l) => l.startsWith("event: "))?.slice(7) ?? "message";
      const data = lines
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) };
    });
}

const msg = (text: string) => ({ role: "contact", text, at: new Date().toISOString() });

async function setup(opts: { withFaq: boolean; searchFaq?: boolean; chunk?: string }) {
  const provider = await req({
    method: "POST",
    url: "/api/providers",
    payload: { kind: "fake", name: `F${Math.random()}` },
  });
  const created = (
    await req({ method: "POST", url: "/api/attendants", payload: { name: "A" } })
  ).json();
  const config = structuredClone(created.config);
  config.model = { ...config.model, providerId: provider.json().id, model: "eco" };
  config.tools.builtin.searchFaq = opts.searchFaq ?? true;
  if (opts.withFaq) {
    const sc = scoped(s.db(), o.workspaceId());
    const faq = await sc.faqs.insert({ name: "Geral" });
    const src = await sc.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "Site" });
    const text = opts.chunk ?? "aceitamos Pix e cartão";
    const [emb] = await fake.embed([text]);
    await sc.knowledgeChunks.replaceForSource(src.id, [
      {
        text,
        title: null,
        page: null,
        tokens: 5,
        embedding: emb ?? null,
        embeddingModel: "bge-m3",
      },
    ]);
    config.knowledge.faqIds = [faq.id];
  }
  const put = await req({
    method: "PUT",
    url: `/api/attendants/${created.id}`,
    payload: { config },
  });
  expect(put.statusCode).toBe(200);
  return created.id as string;
}

const play = (id: string, text: string) =>
  req({
    method: "POST",
    url: `/api/attendants/${id}/playground`,
    payload: { messages: [msg(text)] },
  });

describe("FAQ na janela de teste", () => {
  it("evento knowledge lista a fonte e vem antes do reply", async () => {
    current = fake;
    const id = await setup({ withFaq: true });
    const events = parseSse((await play(id, "aceitam Pix?")).body);
    const names = events.map((e) => e.event);
    expect(names.indexOf("knowledge")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("knowledge")).toBeLessThan(names.indexOf("reply"));
    const k = events.find((e) => e.event === "knowledge")?.data;
    expect(k.warning).toBeNull();
    expect(k.hits[0]).toMatchObject({ sourceTitle: "Site", page: null });
    expect(k.hits[0].preview).toContain("Pix");
  });

  it("#ferramenta:buscar_faq gera um passo com a saída da busca", async () => {
    current = fake;
    const id = await setup({ withFaq: true, chunk: "aceitamos Pix #ferramenta:buscar_faq" });
    const events = parseSse((await play(id, "Pix #ferramenta:buscar_faq")).body);
    const step = events.find((e) => e.event === "step")?.data;
    expect(step.name).toBe("buscar_faq");
    expect(step.output[0]).toEqual({
      trecho: "aceitamos Pix #ferramenta:buscar_faq",
      fonte: "Site",
    });
  });

  it("searchFaq=false: a ferramenta não é oferecida", async () => {
    current = fake;
    const id = await setup({
      withFaq: true,
      searchFaq: false,
      chunk: "aceitamos Pix #ferramenta:buscar_faq",
    });
    const events = parseSse((await play(id, "Pix #ferramenta:buscar_faq")).body);
    expect(events.find((e) => e.event === "step")).toBeUndefined();
    expect(events.find((e) => e.event === "knowledge")?.data.hits).toHaveLength(1);
  });

  it("embedder que lança: resposta sai normal e o aviso aparece", async () => {
    current = {
      model: "bge-m3",
      embed: async () => {
        throw new Error("fora do ar");
      },
    };
    const id = await setup({ withFaq: true });
    const events = parseSse((await play(id, "Pix")).body);
    expect(events.find((e) => e.event === "reply")?.data.text).toContain("eco:");
    expect(events.find((e) => e.event === "error")).toBeUndefined();
    expect(events.find((e) => e.event === "knowledge")?.data).toEqual({
      hits: [],
      warning: "busca no FAQ indisponível",
    });
  });

  it("falha ao montar o embedder também vira aviso", async () => {
    embedderFor.mockRejectedValueOnce(new Error("chave"));
    const id = await setup({ withFaq: true });
    const events = parseSse((await play(id, "Pix")).body);
    expect(events.find((e) => e.event === "knowledge")?.data.warning).toBe(
      "busca no FAQ indisponível",
    );
    expect(events.find((e) => e.event === "reply")).toBeDefined();
  });

  it("atendente sem FAQ: sem evento knowledge e sem embedder", async () => {
    current = fake;
    const id = await setup({ withFaq: false });
    embedderFor.mockClear();
    const events = parseSse((await play(id, "Pix")).body);
    expect(events.map((e) => e.event)).not.toContain("knowledge");
    expect(events.find((e) => e.event === "reply")).toBeDefined();
    expect(embedderFor).not.toHaveBeenCalled();
  });
});
