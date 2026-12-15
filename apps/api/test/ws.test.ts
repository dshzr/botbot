import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { visitorExternalId } from "@botbot/core";
import { scoped } from "@botbot/db";
import { type BotbotEvent, createValkey, eventsChannel, publishEvent } from "@botbot/queue";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { useOwner, useTestServer, valkeyUrl, WEB_URL } from "./helpers.ts";

// Canal próprio deste arquivo: nada chega dos servidores de desenvolvimento nem vai para eles.
const channel = eventsChannel(`botbot-test-${randomBytes(4).toString("hex")}`);
const valkey = createValkey(valkeyUrl());
afterAll(async () => {
  await valkey.quit();
});

const PING_MS = 100;
const AUTH_MS = 300;
const s = useTestServer(
  {},
  { realtime: { valkey, eventsChannel: channel, pingMs: PING_MS, authTimeoutMs: AUTH_MS } },
);
const o = useOwner(s);

let base = "";
beforeAll(async () => {
  await s.app().listen({ port: 0, host: "127.0.0.1" });
  base = `ws://127.0.0.1:${(s.app().server.address() as AddressInfo).port}`;
});

const SHOP = "https://loja.exemplo.com.br";

type Frame = { type: string; workspaceId?: string; payload?: Record<string, unknown> };
type Client = {
  ws: WebSocket;
  frames: Frame[];
  closed: Promise<{ code: number }>;
};
type Opened = { status: number } | Client;

/** Abre o socket; recusa antes do upgrade devolve o status HTTP. */
function open(path: string, headers: Record<string, string> = {}): Promise<Opened> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base}${path}`, { headers });
    const frames: Frame[] = [];
    const closed = new Promise<{ code: number }>((r) => ws.on("close", (code) => r({ code })));
    ws.on("message", (raw) => frames.push(JSON.parse(String(raw)) as Frame));
    ws.once("unexpected-response", (_req, res) => {
      resolve({ status: res.statusCode ?? 0 });
      res.resume();
      ws.terminate();
    });
    ws.once("open", () => resolve({ ws, frames, closed }));
    ws.once("error", (err) => {
      if (ws.readyState !== WebSocket.CLOSED) reject(err);
    });
  });
}

function client(o: Opened): Client {
  if ("status" in o) throw new Error(`recusado com ${o.status}`);
  return o;
}

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("tempo esgotado esperando a condição");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const ofType = (c: Client, type: string) => c.frames.filter((f) => f.type === type);

async function panel(headers: Record<string, string> = {}) {
  const c = client(await open("/api/ws", { cookie: o.cookie(), origin: WEB_URL, ...headers }));
  await until(() => ofType(c, "ready").length === 1);
  return c;
}

async function visitor(publicKey: string, token: string, origin = SHOP) {
  const c = client(await open(`/api/public/ws?inbox=${publicKey}`, { origin }));
  c.ws.send(JSON.stringify({ type: "auth", token }));
  await until(() => ofType(c, "ready").length === 1 || c.ws.readyState !== WebSocket.OPEN);
  return c;
}

async function closeAll(...cs: Client[]) {
  for (const c of cs) c.ws.close();
  await Promise.all(cs.map((c) => c.closed));
}

const emit = (event: BotbotEvent) => publishEvent(valkey, event, channel);

const stats = () => s.app().realtime.stats();

async function numsub(): Promise<number> {
  const reply = (await valkey.call("PUBSUB", "NUMSUB", channel)) as [string, number];
  return Number(reply[1]);
}

/** Mensagem no formato do banco (como o worker publica), com os campos internos. */
function messageRow(over: Record<string, unknown>) {
  return {
    id: randomUUID(),
    workspaceId: o.workspaceId(),
    conversationId: randomUUID(),
    inboxId: randomUUID(),
    direction: "in",
    author: "contact",
    kind: "text",
    text: "oi",
    mediaId: null,
    externalId: "ext-1",
    sendStatus: null,
    sendError: null,
    agentRunId: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  };
}

describe("GET /api/ws (painel)", () => {
  it("sem cookie → 401 antes do upgrade", async () => {
    expect(await open("/api/ws", { origin: WEB_URL })).toEqual({ status: 401 });
  });

  it("Origin errado ou ausente → 403 antes do upgrade", async () => {
    expect(await open("/api/ws", { cookie: o.cookie(), origin: SHOP })).toEqual({ status: 403 });
    expect(await open("/api/ws", { cookie: o.cookie() })).toEqual({ status: 403 });
  });

  it("entrega só os eventos do workspace da sessão, no formato { type, workspaceId, payload }", async () => {
    const c = await panel();
    const other = randomUUID();
    await emit({ type: "inbox.updated", workspaceId: other, payload: { de: "B" } });
    await emit({ type: "inbox.updated", workspaceId: o.workspaceId(), payload: { de: "A" } });
    await until(() => ofType(c, "inbox.updated").length >= 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(ofType(c, "inbox.updated")).toEqual([
      { type: "inbox.updated", workspaceId: o.workspaceId(), payload: { de: "A" } },
    ]);
    await closeAll(c);
  });

  it("fecha a conexão que não responde ao ping", async () => {
    const c = await panel();
    expect(stats().panel).toBe(1);
    // Para de ler o socket: o pong não volta.
    (c.ws as unknown as { _socket: { pause(): void } })._socket.pause();
    await until(() => stats().panel === 0, PING_MS * 10);
    c.ws.terminate();
  });
});

describe("GET /api/public/ws (visitante)", () => {
  let widgetKey = "";
  let pageKey = "";
  let inboxId = "";
  let conv1 = "";
  let conv2 = "";
  const token1 = randomBytes(24).toString("base64url");
  const token2 = randomBytes(24).toString("base64url");

  beforeAll(async () => {
    const db = scoped(s.db(), o.workspaceId());
    const widget = await db.inboxes.insert({
      name: "Site",
      channel: "widget",
      config: { allowedDomains: ["loja.exemplo.com.br"] },
    });
    widgetKey = widget.publicKey;
    inboxId = widget.id;
    pageKey = (
      await db.inboxes.insert({
        name: "Página",
        channel: "pagina_publica",
        config: { slug: "loja" },
      })
    ).publicKey;
    const c1 = await db.contacts.upsertByExternalId(inboxId, visitorExternalId(token1));
    const c2 = await db.contacts.upsertByExternalId(inboxId, visitorExternalId(token2));
    const open = { inboxId, state: "bot", lastMessageFrom: "contact" } as const;
    conv1 = (await db.conversations.insert({ ...open, contactId: c1.id })).id;
    conv2 = (await db.conversations.insert({ ...open, contactId: c2.id })).id;
  });

  it("caixa inexistente → 404; Origin fora da regra da caixa → 403", async () => {
    expect(await open("/api/public/ws?inbox=nao-existe", { origin: SHOP })).toEqual({
      status: 404,
    });
    expect(await open("/api/public/ws", { origin: SHOP })).toEqual({ status: 400 });
    // widget com domínios: o Origin precisa estar na lista
    expect(
      await open(`/api/public/ws?inbox=${widgetKey}`, { origin: "https://atacante.com" }),
    ).toEqual({ status: 403 });
    expect(await open(`/api/public/ws?inbox=${widgetKey}`, {})).toEqual({ status: 403 });
    // página pública: só o WEB_URL
    expect(await open(`/api/public/ws?inbox=${pageKey}`, { origin: SHOP })).toEqual({
      status: 403,
    });
    const page = await visitor(pageKey, token1, WEB_URL);
    expect(ofType(page, "ready")).toHaveLength(1);
    await closeAll(page);
  });

  it("sem o quadro de auth dentro do prazo, a conexão fecha (o cookie do painel não vale)", async () => {
    const c = client(
      await open(`/api/public/ws?inbox=${widgetKey}`, { origin: SHOP, cookie: o.cookie() }),
    );
    const started = Date.now();
    expect((await c.closed).code).toBe(4001);
    expect(Date.now() - started).toBeGreaterThanOrEqual(AUTH_MS - 20);
    expect(c.frames).toEqual([]);
  });

  it("primeiro quadro que não é auth ou token inválido → fecha", async () => {
    const a = client(await open(`/api/public/ws?inbox=${widgetKey}`, { origin: SHOP }));
    a.ws.send(JSON.stringify({ type: "message", text: "oi" }));
    expect((await a.closed).code).toBe(4001);
    const b = client(await open(`/api/public/ws?inbox=${widgetKey}`, { origin: SHOP }));
    b.ws.send(JSON.stringify({ type: "auth", token: "curto" }));
    expect((await b.closed).code).toBe(4001);
  });

  it("quadro acima de 4 KB derruba a conexão", async () => {
    const c = await visitor(widgetKey, token1);
    c.ws.send("x".repeat(4097));
    expect((await c.closed).code).toBe(1009);
  });

  it("visitante só recebe as mensagens da própria conversa, saneadas; token errado não recebe nada", async () => {
    const v1 = await visitor(widgetKey, token1);
    const stranger = await visitor(widgetKey, randomBytes(24).toString("base64url"));
    const p = await panel();
    const ws = o.workspaceId();
    const mine = (over: Record<string, unknown>) =>
      messageRow({ conversationId: conv1, inboxId, ...over });

    const inbound = mine({ text: "minha pergunta" });
    const sent = mine({
      direction: "out",
      author: "bot",
      text: "resposta",
      sendStatus: "enviada",
      agentRunId: randomUUID(),
      externalId: "canal-9",
    });
    const events: BotbotEvent[] = [
      // de outro contato
      {
        type: "message.created",
        workspaceId: ws,
        payload: { conversationId: conv2, message: messageRow({ conversationId: conv2, inboxId }) },
      },
      // saídas que não chegaram a ser enviadas
      {
        type: "message.created",
        workspaceId: ws,
        payload: {
          conversationId: conv1,
          message: mine({ direction: "out", author: "bot", sendStatus: "pendente" }),
        },
      },
      {
        type: "message.updated",
        workspaceId: ws,
        payload: {
          conversationId: conv1,
          message: mine({
            direction: "out",
            author: "bot",
            sendStatus: "cancelada",
            sendError: "conversa_com_humano",
          }),
        },
      },
      {
        type: "message.updated",
        workspaceId: ws,
        payload: {
          conversationId: conv1,
          message: mine({ direction: "out", author: "human", sendStatus: "erro" }),
        },
      },
      // eventos internos
      {
        type: "conversation.handoff",
        workspaceId: ws,
        payload: { conversationId: conv1, reason: "x" },
      },
      { type: "conversation.state", workspaceId: ws, payload: { conversationId: conv1 } },
      { type: "inbox.updated", workspaceId: ws, payload: { inboxId } },
      // mesmo id de conversa, outro workspace
      {
        type: "message.created",
        workspaceId: randomUUID(),
        payload: { conversationId: conv1, message: mine({ text: "de outro workspace" }) },
      },
      // as duas que valem
      {
        type: "message.created",
        workspaceId: ws,
        payload: { conversationId: conv1, message: inbound },
      },
      {
        type: "message.updated",
        workspaceId: ws,
        payload: { conversationId: conv1, message: sent },
      },
    ];
    for (const e of events) await emit(e);

    await until(() => ofType(v1, "message").length >= 2);
    await until(() => p.frames.length >= 1 + 9);
    await new Promise((r) => setTimeout(r, 50));
    expect(v1.frames.filter((f) => f.type !== "ready")).toEqual([
      {
        type: "message",
        payload: {
          id: inbound.id,
          conversationId: conv1,
          direction: "in",
          author: "contact",
          kind: "text",
          text: "minha pergunta",
          mediaId: null,
          createdAt: inbound.createdAt,
        },
      },
      {
        type: "message",
        payload: {
          id: sent.id,
          conversationId: conv1,
          direction: "out",
          author: "atendente",
          kind: "text",
          text: "resposta",
          mediaId: null,
          createdAt: sent.createdAt,
        },
      },
    ]);
    expect(stranger.frames.filter((f) => f.type !== "ready")).toEqual([]);
    // O painel recebe tudo do workspace (9 eventos), sem o de outro workspace.
    expect(p.frames.filter((f) => f.type !== "ready")).toHaveLength(9);
    // O token cru nunca aparece no log.
    expect(s.logs.text).not.toContain(token1);
    await closeAll(v1, stranger, p);
  });

  it("token sem contato fica aberto e passa a receber quando o contato existir, inclusive em conversa nova", async () => {
    const token = randomBytes(24).toString("base64url");
    const v = await visitor(widgetKey, token);
    expect(ofType(v, "ready")).toHaveLength(1);

    const db = scoped(s.db(), o.workspaceId());
    const contact = await db.contacts.upsertByExternalId(inboxId, visitorExternalId(token));
    const base = { inboxId, contactId: contact.id, lastMessageFrom: "contact" } as const;
    const first = await db.conversations.insert({ ...base, state: "bot" });
    const m1 = messageRow({ conversationId: first.id, inboxId, text: "primeira" });
    await emit({
      type: "message.created",
      workspaceId: o.workspaceId(),
      payload: { conversationId: first.id, message: m1 },
    });
    await until(() => ofType(v, "message").length === 1);

    await db.conversations.setState(first.id, "encerrada");
    const second = await db.conversations.insert({ ...base, state: "bot" });
    const m2 = messageRow({ conversationId: second.id, inboxId, text: "segunda" });
    await emit({
      type: "message.created",
      workspaceId: o.workspaceId(),
      payload: { conversationId: second.id, message: m2 },
    });
    await until(() => ofType(v, "message").length === 2);
    expect(ofType(v, "message").map((f) => f.payload?.text)).toEqual(["primeira", "segunda"]);
    await closeAll(v);
  });

  it("até 5 sockets por visitante", async () => {
    const token = randomBytes(24).toString("base64url");
    const five: Client[] = [];
    for (let i = 0; i < 5; i++) five.push(await visitor(widgetKey, token));
    expect(five.every((c) => ofType(c, "ready").length === 1)).toBe(true);
    const sixth = client(await open(`/api/public/ws?inbox=${widgetKey}`, { origin: SHOP }));
    sixth.ws.send(JSON.stringify({ type: "auth", token }));
    expect((await sixth.closed).code).toBe(4029);
    await closeAll(...five);
  });

  it("até 20 sockets por IP; acima disso, 429 antes do upgrade", async () => {
    const many: Client[] = [];
    for (let i = 0; i < 20; i++) {
      many.push(await visitor(widgetKey, randomBytes(24).toString("base64url")));
    }
    expect(await open(`/api/public/ws?inbox=${widgetKey}`, { origin: SHOP })).toEqual({
      status: 429,
    });
    await closeAll(...many);
    await until(() => stats().visitor === 0);
    const again = await visitor(widgetKey, token1);
    expect(ofType(again, "ready")).toHaveLength(1);
    await closeAll(again);
  });
});

describe("hub", () => {
  let hubKey = "";
  it("uma inscrição só no Valkey com 3 sockets; fechar o socket o tira do hub", async () => {
    const a = await panel();
    const b = await panel();
    hubKey = (
      await scoped(s.db(), o.workspaceId()).inboxes.insert({ name: "Hub", channel: "widget" })
    ).publicKey;
    const v = await visitor(hubKey, randomBytes(24).toString("base64url"), WEB_URL);
    expect(ofType(v, "ready")).toHaveLength(1);
    expect(stats()).toMatchObject({ panel: 2, visitor: 1 });
    expect(await numsub()).toBe(1);
    await closeAll(a, b, v);
    await until(() => stats().panel === 0 && stats().visitor === 0);
    expect(await numsub()).toBe(1);
  });

  it("o encerramento da API fecha os sockets e a inscrição", async () => {
    const a = await panel();
    expect(await numsub()).toBe(1);
    const pending = client(await open(`/api/public/ws?inbox=${hubKey}`, { origin: WEB_URL }));
    await s.app().close();
    expect((await a.closed).code).toBe(1001);
    expect([1001, 1005]).toContain((await pending.closed).code);
    expect(await numsub()).toBe(0);
    expect(stats()).toEqual({ panel: 0, visitor: 0, pending: 0, subscribed: false, timers: 0 });
  });
});
