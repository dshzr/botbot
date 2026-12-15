import { randomUUID } from "node:crypto";
import { ingestInbound } from "@botbot/channels";
import { type RunStep, scoped } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer, WEB_URL } from "./helpers.ts";
import { usePipeline } from "./pipeline-helpers.ts";

const p = usePipeline();
const s = useTestServer({}, p.serverDeps);
const o = useOwner(s);

const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });
const post = (url: string, payload: object = {}) => req({ method: "POST", url, payload });
const sc = () => scoped(s.db(), o.workspaceId());

const FAREWELL = "Obrigado pelo contato, até logo!";
let attendantId = "";
let inboxId = "";
let humanInboxId = "";
let other: {
  conversationId: string;
  messageId: string;
  contactId: string;
  mediaId: string;
  runId: string;
};

const ingestDeps = () => ({
  db: s.db(),
  valkey: p.valkey,
  queues: p.queues,
  eventsChannel: p.channel,
  log: { warn() {} },
  now: () => new Date(),
  timing: { groupingWindowMs: 60_000 },
});

/** Mensagem do contato pela entrada real: cria a conversa e agenda o turno (atrasado). */
async function incoming(
  text: string,
  opts: { visitor?: string; inbox?: string; workspaceId?: string; name?: string } = {},
) {
  return ingestInbound(ingestDeps(), {
    workspaceId: opts.workspaceId ?? o.workspaceId(),
    inboxId: opts.inbox ?? inboxId,
    externalId: `web:${randomUUID()}`,
    contact: { externalId: opts.visitor ?? randomUUID(), name: opts.name ?? null },
    kind: "text",
    text,
    receivedAt: new Date(),
  });
}

const pendingTurn = async (conversationId: string) => {
  const jobId = await p.queues.inbound.getDeduplicationJobId(`inbound-${conversationId}`);
  const job = jobId ? await p.queues.inbound.getJob(jobId) : undefined;
  return job ? await job.getState() : null;
};

/** Execução do bot gravada direto (atendente e versão próprios do workspace). */
async function makeRun(
  sc: ReturnType<typeof scoped>,
  conversationId: string,
  model = "m",
  steps?: RunStep[],
) {
  const attendant = await sc.attendants.insert({ name: "Robô" });
  const version = await sc.attendantVersions.insert({
    attendantId: attendant.id,
    number: 1,
    config: {},
    createdBy: "teste",
  });
  return sc.runs.insert({
    attendantId: attendant.id,
    attendantVersionId: version.id,
    conversationId,
    providerKind: "fake",
    billing: "api",
    model,
    inputTokens: 12,
    outputTokens: 34,
    costUsd: null,
    durationMs: 56,
    status: "ok",
    error: null,
    skippedReason: null,
    ...(steps ? { steps } : {}),
  });
}

beforeAll(async () => {
  const created = await post("/api/attendants", { name: "Loja" });
  attendantId = created.json().id;
  const config = created.json().config;
  config.safety.farewellMessage = FAREWELL;
  const put = await req({
    method: "PUT",
    url: `/api/attendants/${attendantId}`,
    payload: { config },
  });
  expect(put.statusCode, put.body).toBe(200);
  const inbox = await post("/api/inboxes", { name: "Site", channel: "widget", attendantId });
  inboxId = inbox.json().id;
  humanInboxId = (
    await sc().inboxes.insert({ name: "Só gente", channel: "widget", mode: "humano" })
  ).id;

  const ws = await makeWorkspace(s.db(), "Outro");
  const so = scoped(s.db(), ws.id);
  const oInbox = await so.inboxes.insert({ name: "Alheia", channel: "widget" });
  const r = await incoming("alheio", { workspaceId: ws.id, inbox: oInbox.id });
  const conv = await so.conversations.get(r.conversationId);
  const media = await so.media.insert({
    fileKey: `${ws.id}/x`,
    mediaType: "image/png",
    sizeBytes: 1,
    filename: "x.png",
  });
  const run = await makeRun(so, r.conversationId);
  other = {
    conversationId: r.conversationId,
    messageId: r.messageId,
    contactId: conv?.contactId ?? "",
    mediaId: media.id,
    runId: run.id,
  };
});

describe("lista e detalhe", () => {
  it("filtros, busca escapada e cursor", async () => {
    const a = await incoming("quero 100% de desconto", { name: "Maria Lista" });
    const b = await incoming("frete para 1000 km", { name: "João Lista" });
    await post(`/api/conversations/${b.conversationId}/assume`);
    const ids = async (qs: string) =>
      (await req({ method: "GET", url: `/api/conversations${qs}` }))
        .json()
        .items.map((i: { id: string }) => i.id);
    expect(await ids("?filter=humano")).toContain(b.conversationId);
    expect(await ids("?filter=humano")).not.toContain(a.conversationId);
    expect(await ids("?filter=bot")).toContain(a.conversationId);
    expect(await ids(`?q=${encodeURIComponent("100%")}`)).toEqual([a.conversationId]);
    expect(await ids("?q=maria%20lista")).toEqual([a.conversationId]);
    expect((await req({ method: "GET", url: "/api/conversations?filter=nada" })).statusCode).toBe(
      400,
    );

    const res = await req({ method: "GET", url: `/api/conversations?q=Lista` });
    const item = res.json().items.find((i: { id: string }) => i.id === a.conversationId);
    expect(item).toMatchObject({
      id: a.conversationId,
      state: "bot",
      inbox: { id: inboxId, title: "Site", channel: "widget" },
      contact: { name: "Maria Lista", phone: null },
      lastMessage: { text: "quero 100% de desconto", direction: "in" },
    });
    expect(typeof item.lastMessageAt).toBe("string");

    // Cursor: páginas de 30; com 30+ conversas a segunda página continua sem repetir.
    for (let i = 0; i < 31; i++) await incoming(`pagina ${i}`, { name: `Página ${i}` });
    const first = (await req({ method: "GET", url: "/api/conversations?q=pagina" })).json();
    expect(first.items).toHaveLength(30);
    expect(typeof first.nextCursor).toBe("string");
    const second = (
      await req({ method: "GET", url: `/api/conversations?q=pagina&cursor=${first.nextCursor}` })
    ).json();
    expect(second.items).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = [...first.items, ...second.items].map((i: { id: string }) => i.id);
    expect(new Set(all).size).toBe(31);
    expect((await req({ method: "GET", url: "/api/conversations?cursor=lixo" })).statusCode).toBe(
      400,
    );
  });

  it("detalhe com contato, mensagens (com agentRunId) e ?before=", async () => {
    const visitor = randomUUID();
    const r = await incoming("um", { visitor, name: "Ana Detalhe" });
    await incoming("dois", { visitor });
    await incoming("três", { visitor });
    const res = await req({ method: "GET", url: `/api/conversations/${r.conversationId}` });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.conversation).toMatchObject({ id: r.conversationId, state: "bot" });
    expect(body.contact).toMatchObject({ name: "Ana Detalhe", notes: "" });
    expect(body.inbox).toMatchObject({
      id: inboxId,
      title: "Site",
      channel: "widget",
      mode: "bot",
    });
    expect(body.messages.map((m: { text: string }) => m.text)).toEqual(["um", "dois", "três"]);
    expect(body.messages[0]).toHaveProperty("agentRunId", null);
    const before = body.messages[2].id;
    const page = await req({
      method: "GET",
      url: `/api/conversations/${r.conversationId}?before=${before}`,
    });
    expect(page.json().messages.map((m: { text: string }) => m.text)).toEqual(["um", "dois"]);
  });
});

describe("ações", () => {
  it("assumir → humano, publica o evento e cancela o turno pendente", async () => {
    const r = await incoming("preciso de ajuda");
    expect(await pendingTurn(r.conversationId)).toBe("delayed");
    const res = await post(`/api/conversations/${r.conversationId}/assume`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: r.conversationId, state: "humano" });
    expect(await pendingTurn(r.conversationId)).toBeNull();
    await p.waitEvent(
      (e) =>
        e.type === "conversation.state" &&
        e.workspaceId === o.workspaceId() &&
        e.payload.conversationId === r.conversationId &&
        e.payload.state === "humano",
    );
    // Sem mensagem de passagem.
    const msgs = await sc().messages.listFor(r.conversationId, { limit: 50 });
    expect(msgs.filter((m) => m.direction === "out")).toEqual([]);
    // De novo: idempotente.
    expect((await post(`/api/conversations/${r.conversationId}/assume`)).statusCode).toBe(200);
  });

  it("resposta humana numa conversa com o bot → humano, grava e enfileira a entrega", async () => {
    const r = await incoming("oi");
    const res = await post(`/api/conversations/${r.conversationId}/messages`, {
      text: "  Olá, sou a Ana  ",
    });
    expect(res.statusCode, res.body).toBe(201);
    const msg = res.json();
    expect(msg).toMatchObject({
      direction: "out",
      author: "human",
      text: "Olá, sou a Ana",
      sendStatus: "pendente",
    });
    expect((await sc().conversations.get(r.conversationId))?.state).toBe("humano");
    expect((await sc().conversations.get(r.conversationId))?.lastMessageFrom).toBe("human");
    expect(await pendingTurn(r.conversationId)).toBeNull();
    expect(await p.queues.outbound.getJob(`outbound-${msg.id}`)).toBeTruthy();
    await p.waitEvent(
      (e) => e.type === "message.created" && (e.payload.message as { id: string }).id === msg.id,
    );
    await p.waitEvent(
      (e) => e.type === "conversation.state" && e.payload.conversationId === r.conversationId,
    );
  });

  it("resposta: texto vazio, longo demais, mídia alheia e conversa encerrada", async () => {
    const r = await incoming("oi");
    const url = `/api/conversations/${r.conversationId}/messages`;
    expect((await post(url, { text: "   " })).statusCode).toBe(400);
    expect((await post(url, { text: "x".repeat(4001) })).statusCode).toBe(400);
    expect((await post(url, { text: "", mediaId: other.mediaId })).statusCode).toBe(404);
    const media = await sc().media.insert({
      fileKey: `${o.workspaceId()}/foto`,
      mediaType: "image/png",
      sizeBytes: 10,
      filename: "foto.png",
    });
    const withMedia = await post(url, { text: "", mediaId: media.id });
    expect(withMedia.statusCode, withMedia.body).toBe(201);
    expect(withMedia.json()).toMatchObject({ kind: "image", mediaId: media.id, text: "" });
    await post(`/api/conversations/${r.conversationId}/close`);
    const closed = await post(url, { text: "tarde demais" });
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toEqual({ error: "conversa_encerrada" });
    expect((await post(`/api/conversations/${r.conversationId}/assume`)).statusCode).toBe(409);
  });

  it("devolver ao bot", async () => {
    const r = await incoming("oi");
    await post(`/api/conversations/${r.conversationId}/assume`);
    const res = await post(`/api/conversations/${r.conversationId}/return-to-bot`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().state).toBe("bot");
    await p.waitEvent(
      (e) =>
        e.type === "conversation.state" &&
        e.payload.conversationId === r.conversationId &&
        e.payload.state === "bot",
    );

    const h = await incoming("oi", { inbox: humanInboxId });
    const human = await post(`/api/conversations/${h.conversationId}/return-to-bot`);
    expect(human.statusCode).toBe(409);
    expect(human.json()).toEqual({ error: "caixa_em_modo_humano" });

    const bare = await sc().inboxes.insert({ name: "Sem atendente", channel: "widget" });
    const b = await incoming("oi", { inbox: bare.id });
    await post(`/api/conversations/${b.conversationId}/assume`);
    const none = await post(`/api/conversations/${b.conversationId}/return-to-bot`);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ error: "caixa_sem_atendente" });
  });

  it("encerrar manda a despedida do atendente", async () => {
    const r = await incoming("tchau");
    const res = await post(`/api/conversations/${r.conversationId}/close`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().state).toBe("encerrada");
    const out = (await sc().messages.listFor(r.conversationId, { limit: 50 })).filter(
      (m) => m.direction === "out",
    );
    expect(out.map((m) => [m.author, m.text])).toEqual([["system", FAREWELL]]);
    const again = await post(`/api/conversations/${r.conversationId}/close`);
    expect(again.statusCode).toBe(409);
  });

  it("retry: só mensagem com erro volta para pendente e é enfileirada", async () => {
    const r = await incoming("oi");
    const sent = (
      await post(`/api/conversations/${r.conversationId}/messages`, { text: "resposta" })
    ).json();
    const retryUrl = `/api/conversations/${r.conversationId}/messages/${sent.id}/retry`;
    expect((await post(retryUrl)).statusCode).toBe(409);
    await p.queues.outbound.remove(`outbound-${sent.id}`);
    await sc().messages.setSendStatus(sent.id, "erro", { error: "falhou" });
    const res = await post(retryUrl);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: sent.id, sendStatus: "pendente" });
    expect(await p.queues.outbound.getJob(`outbound-${sent.id}`)).toBeTruthy();
    await p.waitEvent(
      (e) => e.type === "message.updated" && (e.payload.message as { id: string })?.id === sent.id,
    );
    // Mensagem do contato não tem retry.
    expect(
      (await post(`/api/conversations/${r.conversationId}/messages/${r.messageId}/retry`))
        .statusCode,
    ).toBe(409);
  });

  it("contato: nome e notas", async () => {
    const r = await incoming("oi");
    const conv = await sc().conversations.get(r.conversationId);
    const url = `/api/contacts/${conv?.contactId}`;
    const res = await req({
      method: "PATCH",
      url,
      payload: { name: " Carla ", notes: "Cliente VIP" },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ name: "Carla", notes: "Cliente VIP" });
    expect(
      (await req({ method: "PATCH", url, payload: { name: "x".repeat(121) } })).statusCode,
    ).toBe(400);
    expect(
      (await req({ method: "PATCH", url, payload: { notes: "x".repeat(2001) } })).statusCode,
    ).toBe(400);
  });
});

describe("passos do bot", () => {
  it("GET /api/runs/:id devolve o registro do turno", async () => {
    const r = await incoming("oi");
    const run = await makeRun(sc(), r.conversationId, "modelo-x");
    const res = await req({ method: "GET", url: `/api/runs/${run.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      id: run.id,
      conversationId: r.conversationId,
      model: "modelo-x",
      status: "ok",
      inputTokens: 12,
      outputTokens: 34,
      durationMs: 56,
      error: null,
      skippedReason: null,
      steps: null,
    });
  });

  it("GET /api/runs/:id devolve os passos gravados", async () => {
    const r = await incoming("oi");
    const steps: RunStep[] = [
      {
        type: "tool_call",
        name: "buscar_faq",
        input: '{"pergunta":"horário"}',
        output: '{"resposta":"9h"}',
        error: null,
        ms: 15,
      },
    ];
    const run = await makeRun(sc(), r.conversationId, "modelo-y", steps);
    const res = await req({ method: "GET", url: `/api/runs/${run.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().steps).toEqual(steps);
  });
});

describe("isolamento das conversas", () => {
  it("recurso de outro workspace → 404 em todas as rotas", async () => {
    const c = other.conversationId;
    const calls: InjectOptions[] = [
      { method: "GET", url: `/api/conversations/${c}` },
      { method: "POST", url: `/api/conversations/${c}/assume`, payload: {} },
      { method: "POST", url: `/api/conversations/${c}/return-to-bot`, payload: {} },
      { method: "POST", url: `/api/conversations/${c}/close`, payload: {} },
      { method: "POST", url: `/api/conversations/${c}/messages`, payload: { text: "oi" } },
      {
        method: "POST",
        url: `/api/conversations/${c}/messages/${other.messageId}/retry`,
        payload: {},
      },
      { method: "PATCH", url: `/api/contacts/${other.contactId}`, payload: { name: "x" } },
      { method: "GET", url: `/api/runs/${other.runId}` },
      { method: "GET", url: "/api/conversations/nao-e-uuid" },
    ];
    for (const call of calls) {
      expect((await req(call)).statusCode, `${call.method} ${call.url}`).toBe(404);
    }
    const list = await req({ method: "GET", url: "/api/conversations?filter=todas" });
    expect(list.json().items.map((i: { id: string }) => i.id)).not.toContain(c);
  });
});
