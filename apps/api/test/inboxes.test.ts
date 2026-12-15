import { ingestInbound } from "@botbot/channels";
import { scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";
import { usePipeline } from "./pipeline-helpers.ts";

const p = usePipeline();
const s = useTestServer({ PUBLIC_API_URL: "https://chat.exemplo.com" }, p.serverDeps);
const o = useOwner(s);

const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });
const post = (url: string, payload: object) => req({ method: "POST", url, payload });
const patch = (url: string, payload: object) => req({ method: "PATCH", url, payload });

async function newAttendant(name: string): Promise<string> {
  const res = await post("/api/attendants", { name });
  expect(res.statusCode).toBe(201);
  return res.json().id;
}

async function newInbox(payload: Record<string, unknown>) {
  const res = await post("/api/inboxes", { name: "Caixa", channel: "widget", ...payload });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; publicKey: string; attendantId: string | null; mode: string };
}

let otherInboxId = "";
let otherAttendantId = "";

beforeAll(async () => {
  const other = await makeWorkspace(s.db(), "Outro");
  const so = scoped(s.db(), other.id);
  otherInboxId = (await so.inboxes.insert({ name: "Alheia", channel: "widget" })).id;
  otherAttendantId = (await so.attendants.insert({ name: "Alheio" })).id;
});

describe("caixas de entrada: CRUD e filtros", () => {
  it("cria, lê, edita e lista com filtros de canal, modo, destino, status e busca", async () => {
    const att = await newAttendant("Loja");
    const widget = await newInbox({ name: "Site da loja", attendantId: att });
    expect(widget).toMatchObject({ channel: "widget", mode: "bot", attendantId: att });
    expect(widget.publicKey).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    const page = await newInbox({
      name: "Página da loja",
      channel: "pagina_publica",
      mode: "humano",
      config: { slug: "loja-crud", title: "Fale com a loja" },
    });
    expect(page.attendantId).toBeNull();

    const got = await req({ method: "GET", url: `/api/inboxes/${widget.id}` });
    expect(got.statusCode).toBe(200);
    expect(got.json()).toMatchObject({ id: widget.id, name: "Site da loja", status: "ativa" });

    const edited = await patch(`/api/inboxes/${widget.id}`, {
      name: "Site novo",
      groupingWindowMs: 2000,
      autoReturnHours: 24,
      schedule: {
        days: { 1: [{ start: "22:00", end: "02:00" }], 2: [{ start: "09:00", end: "24:00" }] },
      },
      outOfHoursMessage: "Voltamos amanhã",
      handoffMessage: "Chamando alguém",
      config: { allowedDomains: ["HTTPS://Loja.Exemplo.com/", "loja.com:8080"], color: "#0a7" },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({
      name: "Site novo",
      groupingWindowMs: 2000,
      autoReturnHours: 24,
      config: { allowedDomains: ["loja.exemplo.com", "loja.com:8080"], color: "#0a7" },
    });

    const list = async (qs: string) =>
      (await req({ method: "GET", url: `/api/inboxes${qs}` }))
        .json()
        .map((i: { id: string }) => i.id);
    expect(await list("?channel=widget")).toContain(widget.id);
    expect(await list("?channel=widget")).not.toContain(page.id);
    expect(await list("?mode=humano")).toEqual([page.id]);
    expect(await list("?target=atendente")).toContain(widget.id);
    expect(await list("?target=humano")).toContain(page.id);
    expect(await list("?target=humano")).not.toContain(widget.id);
    expect(await list("?q=novo")).toEqual([widget.id]);
    expect(await list("?status=encerrada")).toEqual([]);
  });

  it("whatsapp_qr → 201 desconectado (detalhes em whatsapp.test.ts)", async () => {
    const res = await post("/api/inboxes", { name: "Zap", channel: "whatsapp_qr" });
    expect(res.statusCode).toBe(201);
    expect(res.json().config.status).toBe("desconectado");
  });

  it("slug repetido → 409 slug_em_uso; slug inválido → 400", async () => {
    await newInbox({ channel: "pagina_publica", config: { slug: "repetido" } });
    const dup = await post("/api/inboxes", {
      name: "B",
      channel: "pagina_publica",
      config: { slug: "repetido" },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toEqual({ error: "slug_em_uso" });
    for (const slug of ["ab", "Maiúscula", "com espaço", "a".repeat(41)]) {
      const bad = await post("/api/inboxes", {
        name: "C",
        channel: "pagina_publica",
        config: { slug },
      });
      expect(bad.statusCode, slug).toBe(400);
    }
    const noSlug = await post("/api/inboxes", { name: "D", channel: "pagina_publica" });
    expect(noSlug.statusCode).toBe(400);
  });

  it("valida horário, agrupamento, volta automática e domínios", async () => {
    const inbox = await newInbox({});
    const bad: object[] = [
      { schedule: { days: { 1: [{ start: "24:00", end: "10:00" }] } } },
      { schedule: { days: { 1: [{ start: "9:00", end: "10:00" }] } } },
      { schedule: { days: { 7: [{ start: "09:00", end: "10:00" }] } } },
      { groupingWindowMs: 999 },
      { groupingWindowMs: 30_001 },
      { autoReturnHours: 0 },
      { autoReturnHours: 169 },
      { config: { allowedDomains: ["não é host"] } },
      { config: { allowedDomains: Array.from({ length: 21 }, (_, i) => `d${i}.com`) } },
      { mode: "outro" },
    ];
    for (const body of bad) {
      const res = await patch(`/api/inboxes/${inbox.id}`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
    }
    const ok = await patch(`/api/inboxes/${inbox.id}`, { autoReturnHours: null });
    expect(ok.statusCode).toBe(200);
  });

  it("mudar para modo humano tira o atendente (R-X)", async () => {
    const att = await newAttendant("Ana");
    const inbox = await newInbox({ attendantId: att });
    const res = await patch(`/api/inboxes/${inbox.id}`, { mode: "humano" });
    expect(res.json()).toMatchObject({ mode: "humano", attendantId: null });
  });

  it("atendente de outro workspace → 404", async () => {
    const res = await post("/api/inboxes", {
      name: "X",
      channel: "widget",
      attendantId: otherAttendantId,
    });
    expect(res.statusCode).toBe(404);
  });

  it("snippet só do widget, com a chave pública e o endereço público", async () => {
    const widget = await newInbox({});
    const res = await req({ method: "GET", url: `/api/inboxes/${widget.id}/snippet` });
    expect(res.statusCode).toBe(200);
    expect(res.json().snippet).toBe(
      `<script src="https://chat.exemplo.com/api/public/widget.js" data-botbot-inbox="${widget.publicKey}" async></script>`,
    );
    const page = await newInbox({ channel: "pagina_publica", config: { slug: "sem-snippet" } });
    const no = await req({ method: "GET", url: `/api/inboxes/${page.id}/snippet` });
    expect(no.statusCode).toBe(400);
  });

  it("encerrar a caixa encerra as conversas abertas sem despedida e tira as rotas públicas", async () => {
    const inbox = await newInbox({});
    const deps = {
      db: s.db(),
      valkey: p.valkey,
      queues: p.queues,
      eventsChannel: p.channel,
      log: { warn() {} },
      now: () => new Date(),
    };
    const r = await ingestInbound(deps, {
      workspaceId: o.workspaceId(),
      inboxId: inbox.id,
      externalId: "web:fechar-1",
      contact: { externalId: "visitante-fechar", name: null },
      kind: "text",
      text: "oi",
      receivedAt: new Date(),
    });
    const res = await post(`/api/inboxes/${inbox.id}/close`, {});
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: "encerrada", closedConversations: 1 });
    const sc = scoped(s.db(), o.workspaceId());
    expect((await sc.conversations.get(r.conversationId))?.state).toBe("encerrada");
    const msgs = await sc.messages.listFor(r.conversationId, { limit: 50 });
    expect(msgs.filter((m) => m.direction === "out")).toEqual([]);
    const pub = await s.app().inject({
      method: "POST",
      url: `/api/public/chat/${inbox.publicKey}/session`,
      headers: { origin: WEB_URL },
    });
    expect(pub.statusCode).toBe(404);
    // De novo: idempotente.
    expect((await post(`/api/inboxes/${inbox.id}/close`, {})).statusCode).toBe(200);
  });
});

describe("caixas do atendente (PUT /api/attendants/:id/inboxes)", () => {
  it("lista exata: liga as listadas (mesmo de outro atendente) e solta as que ficaram de fora", async () => {
    const ana = await newAttendant("Ana PUT");
    const bia = await newAttendant("Bia PUT");
    const a = await newInbox({ attendantId: ana });
    const b = await newInbox({ attendantId: bia });
    const c = await newInbox({});
    const put = await req({
      method: "PUT",
      url: `/api/attendants/${ana}/inboxes`,
      payload: { inboxIds: [b.id, c.id] },
    });
    expect(put.statusCode, put.body).toBe(200);
    const got = await req({ method: "GET", url: `/api/attendants/${ana}/inboxes` });
    expect(
      got
        .json()
        .map((i: { id: string }) => i.id)
        .sort(),
    ).toEqual([b.id, c.id].sort());
    const sc = scoped(s.db(), o.workspaceId());
    expect((await sc.inboxes.get(a.id))?.attendantId).toBeNull();
    expect((await sc.inboxes.get(b.id))?.attendantId).toBe(ana);
    expect((await sc.inboxes.get(c.id))?.attendantId).toBe(ana);
  });

  it("caixa em modo humano → 400 caixa_em_modo_humano, sem mudar nada", async () => {
    const ana = await newAttendant("Ana humano");
    const kept = await newInbox({ attendantId: ana });
    const human = await newInbox({ mode: "humano" });
    const put = await req({
      method: "PUT",
      url: `/api/attendants/${ana}/inboxes`,
      payload: { inboxIds: [human.id] },
    });
    expect(put.statusCode).toBe(400);
    expect(put.json()).toEqual({ error: "caixa_em_modo_humano" });
    expect((await scoped(s.db(), o.workspaceId()).inboxes.get(kept.id))?.attendantId).toBe(ana);
  });

  it("caixa ou atendente de outro workspace → 404", async () => {
    const ana = await newAttendant("Ana isolada");
    const r1 = await req({
      method: "PUT",
      url: `/api/attendants/${ana}/inboxes`,
      payload: { inboxIds: [otherInboxId] },
    });
    expect(r1.statusCode).toBe(404);
    const r2 = await req({
      method: "PUT",
      url: `/api/attendants/${otherAttendantId}/inboxes`,
      payload: { inboxIds: [] },
    });
    expect(r2.statusCode).toBe(404);
    expect(
      (await req({ method: "GET", url: `/api/attendants/${otherAttendantId}/inboxes` })).statusCode,
    ).toBe(404);
  });
});

describe("isolamento das caixas", () => {
  it("caixa de outro workspace → 404 em todas as rotas", async () => {
    const id = otherInboxId;
    const calls: InjectOptions[] = [
      { method: "GET", url: `/api/inboxes/${id}` },
      { method: "PATCH", url: `/api/inboxes/${id}`, payload: { name: "x" } },
      { method: "POST", url: `/api/inboxes/${id}/close`, payload: {} },
      { method: "GET", url: `/api/inboxes/${id}/snippet` },
    ];
    for (const c of calls) {
      expect((await req(c)).statusCode, `${c.method} ${c.url}`).toBe(404);
    }
    const list = await req({ method: "GET", url: "/api/inboxes" });
    expect(list.json().map((i: { id: string }) => i.id)).not.toContain(id);
  });
});
