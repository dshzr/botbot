import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { KnowledgeJob } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

let failQueue = false;
const recorded: KnowledgeJob[] = [];
const s = useTestServer(
  {},
  {
    enqueue: async (job) => {
      if (failQueue) throw new Error("fila fora do ar");
      recorded.push(job);
    },
  },
);
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

const UNKNOWN = "019e0000-0000-7000-8000-000000000000";
let foreignFaq = "";
let foreignEntry = "";
let foreignWs = "";

beforeAll(async () => {
  const other = await makeWorkspace(s.db(), "Outro");
  foreignWs = other.id;
  const sc = scoped(s.db(), other.id);
  foreignFaq = (await sc.faqs.insert({ name: "Alheio" })).id;
  foreignEntry = (await sc.faqEntries.insert({ faqId: foreignFaq, question: "q", answer: "a" })).id;
});

describe("FAQs", () => {
  it("exige sessão", async () => {
    expect((await s.app().inject({ method: "GET", url: "/api/faqs" })).statusCode).toBe(401);
  });

  it("CRUD com contagens e busca por nome", async () => {
    const created = await req({ method: "POST", url: "/api/faqs", payload: { name: "Vendas" } });
    expect(created.statusCode).toBe(201);
    const faq = created.json();
    expect(faq).toMatchObject({
      name: "Vendas",
      entryCount: 0,
      sourceCount: 0,
      errorCount: 0,
    });

    const sc = scoped(s.db(), o.workspaceId());
    await sc.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "a", status: "erro" });
    await sc.knowledgeSources.insert({ faqId: faq.id, kind: "url", title: "b", status: "pronto" });
    const counted = (await req({ method: "GET", url: "/api/faqs?q=vend" })).json();
    expect(counted[0]).toMatchObject({ sourceCount: 2, errorCount: 1 });

    await req({ method: "POST", url: "/api/faqs", payload: { name: "Suporte" } });
    const found = (await req({ method: "GET", url: "/api/faqs?q=vend" })).json();
    expect(found.map((f: { name: string }) => f.name)).toEqual(["Vendas"]);

    const renamed = await req({
      method: "PATCH",
      url: `/api/faqs/${faq.id}`,
      payload: { name: "Vendas 2" },
    });
    expect(renamed.json().name).toBe("Vendas 2");
    expect((await req({ method: "GET", url: `/api/faqs/${faq.id}` })).json().name).toBe("Vendas 2");

    expect((await req({ method: "DELETE", url: `/api/faqs/${faq.id}` })).statusCode).toBe(204);
    expect((await req({ method: "GET", url: `/api/faqs/${faq.id}` })).statusCode).toBe(404);
  });

  it("nome vazio → 400", async () => {
    const res = await req({ method: "POST", url: "/api/faqs", payload: { name: " " } });
    expect(res.statusCode).toBe(400);
  });

  it("FAQ de outro workspace, inexistente ou não UUID → 404 em toda rota", async () => {
    for (const id of [foreignFaq, UNKNOWN, "nao-e-uuid"]) {
      const calls: InjectOptions[] = [
        { method: "GET", url: `/api/faqs/${id}` },
        { method: "PATCH", url: `/api/faqs/${id}`, payload: { name: "x" } },
        { method: "DELETE", url: `/api/faqs/${id}` },
        { method: "GET", url: `/api/faqs/${id}/entries` },
        {
          method: "POST",
          url: `/api/faqs/${id}/entries`,
          payload: { question: "q", variations: [], answer: "a" },
        },
        { method: "GET", url: `/api/faqs/${id}/sources` },
        { method: "POST", url: `/api/faqs/${id}/sources/url`, payload: { url: "https://a.com" } },
      ];
      for (const call of calls) {
        expect((await req(call)).statusCode, `${call.method} ${call.url}`).toBe(404);
      }
    }
    // Nada do outro workspace foi alterado.
    expect(await scoped(s.db(), foreignWs).faqs.get(foreignFaq)).not.toBeNull();
    expect(await scoped(s.db(), foreignWs).faqs.list()).toHaveLength(1);
  });
});

describe("Entradas", () => {
  let faqId = "";
  beforeAll(async () => {
    faqId = (await req({ method: "POST", url: "/api/faqs", payload: { name: "Entradas" } })).json()
      .id;
  });

  it("criar enfileira index-entry; editar enfileira de novo; apagar remove", async () => {
    recorded.length = 0;
    const created = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/entries`,
      payload: { question: "Aceitam Pix?", variations: ["tem pix?"], answer: "Sim." },
    });
    expect(created.statusCode).toBe(201);
    const entry = created.json();
    expect(recorded).toEqual([
      { name: "index-entry", data: { workspaceId: o.workspaceId(), entryId: entry.id } },
    ]);

    const patched = await req({
      method: "PATCH",
      url: `/api/faqs/${faqId}/entries/${entry.id}`,
      payload: { answer: "Sim, Pix e cartão." },
    });
    expect(patched.json()).toMatchObject({
      question: "Aceitam Pix?",
      answer: "Sim, Pix e cartão.",
    });
    expect(recorded).toHaveLength(2);

    const list = (await req({ method: "GET", url: `/api/faqs/${faqId}/entries` })).json();
    expect(list).toHaveLength(1);
    expect(list[0].variations).toEqual(["tem pix?"]);
    expect((await req({ method: "GET", url: `/api/faqs/${faqId}` })).json().entryCount).toBe(1);

    expect(
      (await req({ method: "DELETE", url: `/api/faqs/${faqId}/entries/${entry.id}` })).statusCode,
    ).toBe(204);
    expect((await req({ method: "GET", url: `/api/faqs/${faqId}/entries` })).json()).toEqual([]);
  });

  it("corpo inválido → 400 e nada enfileirado", async () => {
    recorded.length = 0;
    const res = await req({
      method: "POST",
      url: `/api/faqs/${faqId}/entries`,
      payload: { question: "", answer: "a" },
    });
    expect(res.statusCode).toBe(400);
    expect(recorded).toEqual([]);
  });

  it("entrada de outro workspace (ou de outro FAQ) → 404 e não é tocada", async () => {
    recorded.length = 0;
    const url = `/api/faqs/${faqId}/entries/${foreignEntry}`;
    expect((await req({ method: "PATCH", url, payload: { answer: "x" } })).statusCode).toBe(404);
    expect((await req({ method: "DELETE", url })).statusCode).toBe(404);
    const viaForeignFaq = `/api/faqs/${foreignFaq}/entries/${foreignEntry}`;
    expect((await req({ method: "DELETE", url: viaForeignFaq })).statusCode).toBe(404);
    expect(recorded).toEqual([]);
    expect(await scoped(s.db(), foreignWs).faqEntries.get(foreignEntry)).not.toBeNull();
  });

  it("fila fora do ar → 503 e a entrada nova não fica sem indexação", async () => {
    failQueue = true;
    try {
      const created = await req({
        method: "POST",
        url: `/api/faqs/${faqId}/entries`,
        payload: { question: "Sem fila?", variations: [], answer: "a" },
      });
      expect(created.statusCode).toBe(503);
      expect(created.json()).toEqual({ error: "fila_indisponivel" });
      expect((await req({ method: "GET", url: `/api/faqs/${faqId}/entries` })).json()).toEqual([]);
    } finally {
      failQueue = false;
    }
  });

  it("PATCH com a fila fora do ar → 503 e o texto volta ao anterior", async () => {
    const created = (
      await req({
        method: "POST",
        url: `/api/faqs/${faqId}/entries`,
        payload: { question: "Original?", variations: ["v"], answer: "resposta original" },
      })
    ).json();
    failQueue = true;
    try {
      const res = await req({
        method: "PATCH",
        url: `/api/faqs/${faqId}/entries/${created.id}`,
        payload: { answer: "nova resposta" },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: "fila_indisponivel" });
    } finally {
      failQueue = false;
    }
    const entry = await scoped(s.db(), o.workspaceId()).faqEntries.get(created.id);
    expect(entry).toMatchObject({ question: "Original?", answer: "resposta original" });
  });
});
