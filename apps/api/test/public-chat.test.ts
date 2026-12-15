import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visitorExternalId } from "@botbot/core";
import { scoped, sql } from "@botbot/db";
import { createValkey, eventsChannel, publishEvent } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { useOwner, useTestServer, valkeyUrl, WEB_URL } from "./helpers.ts";

// Chaves e canal próprios deste arquivo: nada cruza com os servidores de desenvolvimento.
const tag = `botbot-test-${randomBytes(4).toString("hex")}`;
const channel = eventsChannel(tag);
const valkey = createValkey(valkeyUrl());

/** Fila falsa: guarda o que a entrada de mensagens agendaria (turno e entregas). */
type Added = { queue: "inbound" | "outbound"; name: string; data: Record<string, unknown> };
const added: Added[] = [];
const fakeQueue = (queue: Added["queue"]) => ({
  add: async (name: string, data: Record<string, unknown>) => {
    added.push({ queue, name, data });
    return {} as never;
  },
});
const turns = () => added.filter((a) => a.queue === "inbound");

const scriptsDir = mkdtempSync(join(tmpdir(), "botbot-widget-"));
writeFileSync(join(scriptsDir, "widget.js"), "/* widget */");
writeFileSync(join(scriptsDir, "page.js"), "/* page */");

const s = useTestServer(
  {},
  {
    realtime: { valkey, eventsChannel: channel, pingMs: 1000, authTimeoutMs: 1000 },
    publicChat: { limitsPrefix: tag, scriptsDir },
    pipeline: {
      queues: { inbound: fakeQueue("inbound"), outbound: fakeQueue("outbound") } as never,
      groupingWindowMs: 1000,
    },
  },
);
const o = useOwner(s);

afterAll(async () => {
  // Contadores dos limites deste arquivo.
  let cursor = "0";
  do {
    const [next, keys] = await valkey.scan(cursor, "MATCH", `${tag}*`, "COUNT", 500);
    cursor = next;
    if (keys.length > 0) await valkey.del(...keys);
  } while (cursor !== "0");
  await valkey.quit();
  rmSync(scriptsDir, { recursive: true, force: true });
});

const SHOP = "https://loja.exemplo.com.br";
let widgetKey = "";
let widgetId = "";
let openKey = "";
let pageKey = "";
let closedSlug = "";

beforeAll(async () => {
  const db = scoped(s.db(), o.workspaceId());
  const widget = await db.inboxes.insert({
    name: "Site da loja",
    channel: "widget",
    config: {
      allowedDomains: ["loja.exemplo.com.br"],
      color: "#0a7",
      initialMessage: "Oi! Como posso ajudar?",
    },
  });
  widgetKey = widget.publicKey;
  widgetId = widget.id;
  openKey = (await db.inboxes.insert({ name: "Sem domínios", channel: "widget" })).publicKey;
  pageKey = (
    await db.inboxes.insert({
      name: "Página",
      channel: "pagina_publica",
      config: { slug: "loja-teste", title: "Fale com a loja", description: "Respondemos já" },
    })
  ).publicKey;
  closedSlug = "fechada";
  const closed = await db.inboxes.insert({
    name: "Fechada",
    channel: "pagina_publica",
    config: { slug: closedSlug },
  });
  await db.inboxes.update(closed.id, { status: "encerrada" });
});

let ipSeq = 0;
/** IP próprio por teste: os limites por IP não vazam de um teste para outro. */
const freshIp = () => `10.0.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;

function call(opts: InjectOptions & { token?: string; ip?: string; origin?: string | null }) {
  const { token, ip, origin, ...rest } = opts;
  const headers: Record<string, string> = { ...(rest.headers as Record<string, string>) };
  if (origin !== null) headers.origin = origin ?? SHOP;
  if (token) headers["x-visitor-token"] = token;
  return s.app().inject({ ...rest, headers, remoteAddress: ip ?? "10.9.9.9" });
}

async function session(
  key = widgetKey,
  extra: { token?: string; ip?: string; origin?: string } = {},
) {
  return call({ method: "POST", url: `/api/public/chat/${key}/session`, ...extra });
}

async function newVisitor(key = widgetKey, origin = SHOP) {
  const res = await session(key, { origin, ip: freshIp() });
  expect(res.statusCode).toBe(200);
  return res.json().visitorToken as string;
}

function send(
  token: string,
  payload: Record<string, unknown>,
  extra: { ip?: string; key?: string; origin?: string } = {},
) {
  return call({
    method: "POST",
    url: `/api/public/chat/${extra.key ?? widgetKey}/messages`,
    token,
    payload,
    ...(extra.ip ? { ip: extra.ip } : {}),
    ...(extra.origin ? { origin: extra.origin } : {}),
  });
}

const countMessages = async () =>
  ((await s.db().execute(sql`select count(*)::int as n from messages`))[0] as { n: number }).n;

describe("POST /api/public/chat/:publicKey/session", () => {
  it("cria o token no servidor e devolve a aparência da caixa", async () => {
    const res = await session(widgetKey, { ip: freshIp() });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.visitorToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.headers["x-visitor-token"]).toBe(body.visitorToken);
    expect(body).toMatchObject({
      conversationId: null,
      inbox: {
        title: "Site da loja",
        color: "#0a7",
        position: "right",
        greeting: "Oi! Como posso ajudar?",
      },
    });
    // Contato criado sem nome, pelo hash do token (o token nunca vai para o banco).
    const contacts = await s
      .db()
      .execute(
        sql`select external_id, name from contacts where external_id = ${visitorExternalId(body.visitorToken)}`,
      );
    expect([...contacts]).toEqual([
      { external_id: visitorExternalId(body.visitorToken), name: null },
    ]);
  });

  it("reaproveita o token válido do cabeçalho e a conversa aberta; token inválido vira um novo", async () => {
    const token = await newVisitor();
    const sent = await send(token, { text: "primeira" }, { ip: freshIp() });
    expect(sent.statusCode).toBe(201);
    const again = await session(widgetKey, { token, ip: freshIp() });
    expect(again.json()).toMatchObject({
      visitorToken: token,
      conversationId: sent.json().conversationId,
    });
    const bad = await session(widgetKey, { token: "curto", ip: freshIp() });
    expect(bad.json().visitorToken).not.toBe("curto");
    expect(bad.json().visitorToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("caixa inexistente → 404; domínio fora da lista → 403", async () => {
    expect((await session("nao-existe")).statusCode).toBe(404);
    const res = await session(widgetKey, { origin: "https://atacante.com" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "dominio_nao_permitido" });
  });

  it("até 30 sessões novas por IP a cada 10 min; a 31ª → 429", async () => {
    const ip = freshIp();
    for (let i = 0; i < 30; i++) expect((await session(widgetKey, { ip })).statusCode).toBe(200);
    const res = await session(widgetKey, { ip });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      error: "muitas_mensagens",
      message: "Muitas mensagens, espere um pouco",
    });
  });
});

describe("POST /api/public/chat/:publicKey/messages", () => {
  it("Origin permitido → 201, mensagem gravada como dado do contato e turno agendado", async () => {
    const token = await newVisitor();
    const before = turns().length;
    const res = await send(token, { text: "  <b>oi</b>  ", website: "" });
    expect(res.statusCode).toBe(201);
    expect(res.headers["x-visitor-token"]).toBe(token);
    const { messageId, conversationId } = res.json();
    const m = await scoped(s.db(), o.workspaceId()).messages.get(messageId);
    expect(m).toMatchObject({
      conversationId,
      direction: "in",
      author: "contact",
      kind: "text",
      text: "<b>oi</b>",
    });
    expect(m?.externalId).toMatch(/^web:[0-9a-f-]{36}$/);
    expect(turns().slice(before)).toEqual([
      {
        queue: "inbound",
        name: "turn",
        data: { workspaceId: o.workspaceId(), conversationId },
      },
    ]);
  });

  it("domínio não cadastrado → 403 sem gravar nada", async () => {
    const token = await newVisitor();
    const n = await countMessages();
    const res = await send(token, { text: "oi" }, { origin: "https://atacante.com" });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "dominio_nao_permitido" });
    expect(await countMessages()).toBe(n);
  });

  it("widget sem domínios cadastrados só aceita a origem do painel (página pública)", async () => {
    const token = await newVisitor(openKey, WEB_URL);
    expect((await send(token, { text: "oi" }, { key: openKey })).statusCode).toBe(403);
    expect((await send(token, { text: "oi" }, { key: openKey, origin: WEB_URL })).statusCode).toBe(
      201,
    );
  });

  it("sem token ou token inválido → 401; cookie do painel não substitui o token", async () => {
    const noToken = await call({
      method: "POST",
      url: `/api/public/chat/${widgetKey}/messages`,
      payload: { text: "oi" },
      headers: { cookie: o.cookie() },
    });
    expect(noToken.statusCode).toBe(401);
    expect((await send("x", { text: "oi" })).statusCode).toBe(401);
  });

  it("campo isca preenchido → 204 sem gravar nem contar", async () => {
    const token = await newVisitor();
    const n = await countMessages();
    const before = turns().length;
    const res = await send(token, { text: "compre já", website: "http://spam" });
    expect(res.statusCode).toBe(204);
    expect(await countMessages()).toBe(n);
    expect(turns().length).toBe(before);
    expect(await valkey.keys(`${tag}*${visitorExternalId(token)}*`)).toEqual([]);
  });

  it("texto vazio ou com mais de 4000 caracteres → 400", async () => {
    const token = await newVisitor();
    expect((await send(token, { text: "   " })).statusCode).toBe(400);
    expect((await send(token, { text: "a".repeat(4001) })).statusCode).toBe(400);
    expect((await send(token, {})).statusCode).toBe(400);
    expect((await send(token, { text: "a".repeat(4000) })).statusCode).toBe(201);
  });

  it("21ª mensagem do visitante em 10 min → 429 sem turno", async () => {
    const token = await newVisitor();
    const ip = freshIp();
    for (let i = 0; i < 20; i++) {
      expect((await send(token, { text: `m${i}` }, { ip })).statusCode).toBe(201);
    }
    const before = turns().length;
    const n = await countMessages();
    const res = await send(token, { text: "mais uma" }, { ip: freshIp() });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toEqual({
      error: "muitas_mensagens",
      message: "Muitas mensagens, espere um pouco",
    });
    expect(turns().length).toBe(before);
    expect(await countMessages()).toBe(n);
  });

  it("61ª mensagem do mesmo IP em 10 min → 429, mesmo com visitantes diferentes", async () => {
    const ip = freshIp();
    for (let v = 0; v < 3; v++) {
      const token = await newVisitor();
      for (let i = 0; i < 20; i++) {
        expect((await send(token, { text: `v${v}m${i}` }, { ip })).statusCode).toBe(201);
      }
    }
    const before = turns().length;
    const res = await send(await newVisitor(), { text: "61" }, { ip });
    expect(res.statusCode).toBe(429);
    expect(turns().length).toBe(before);
    // 64 requisições em série: na suíte inteira (banco disputado) passa de 5 s.
  }, 20_000);

  it("clientId repetido não duplica a mensagem", async () => {
    const token = await newVisitor();
    const clientId = randomUUID();
    const a = await send(token, { text: "uma vez", clientId });
    const b = await send(token, { text: "uma vez", clientId });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(b.json()).toEqual(a.json());
    const m = await scoped(s.db(), o.workspaceId()).messages.findByExternalId(
      widgetId,
      `web:${clientId}`,
    );
    expect(m?.id).toBe(a.json().messageId);
    expect((await send(token, { text: "x", clientId: "nao-uuid" })).statusCode).toBe(400);
  });
});

describe("GET /api/public/chat/:publicKey/messages", () => {
  it("devolve só as conversas do próprio visitante, com saídas já enviadas, depois de `after`", async () => {
    const a = await newVisitor();
    const b = await newVisitor();
    const sentA = await send(a, { text: "segredo do A" });
    const { conversationId } = sentA.json();
    const db = scoped(s.db(), o.workspaceId());
    const pending = await db.messages.insertOutbound({
      conversationId,
      inboxId: widgetId,
      author: "bot",
      text: "ainda pendente",
    });
    const done = await db.messages.insertOutbound({
      conversationId,
      inboxId: widgetId,
      author: "bot",
      text: "resposta enviada",
    });
    await db.messages.setSendStatus(done.id, "enviada");

    const listA = await call({
      method: "GET",
      url: `/api/public/chat/${widgetKey}/messages`,
      token: a,
    });
    expect(listA.statusCode).toBe(200);
    expect(listA.headers["access-control-allow-origin"]).toBe(SHOP);
    const texts = listA.json().messages.map((m: { text: string }) => m.text);
    expect(texts).toEqual(["segredo do A", "resposta enviada"]);
    expect(texts).not.toContain(pending.text);
    expect(listA.json().messages[1]).toEqual({
      id: done.id,
      conversationId,
      direction: "out",
      author: "atendente",
      kind: "text",
      text: "resposta enviada",
      mediaId: null,
      createdAt: done.createdAt.toISOString(),
    });

    const after = listA.json().messages[0].createdAt as string;
    const later = await call({
      method: "GET",
      url: `/api/public/chat/${widgetKey}/messages?after=${encodeURIComponent(after)}`,
      token: a,
    });
    expect(later.json().messages.map((m: { id: string }) => m.id)).toEqual([done.id]);

    const listB = await call({
      method: "GET",
      url: `/api/public/chat/${widgetKey}/messages`,
      token: b,
    });
    expect(listB.json()).toEqual({ messages: [] });
    const stranger = randomBytes(32).toString("base64url");
    const listC = await call({
      method: "GET",
      url: `/api/public/chat/${widgetKey}/messages`,
      token: stranger,
    });
    expect(listC.json()).toEqual({ messages: [] });
    const badAfter = await call({
      method: "GET",
      url: `/api/public/chat/${widgetKey}/messages?after=ontem`,
      token: a,
    });
    expect(badAfter.statusCode).toBe(400);
  });
});

describe("CORS das rotas públicas", () => {
  it("preflight com Origin aceito ecoa a origem, sem credenciais", async () => {
    const res = await call({
      method: "OPTIONS",
      url: `/api/public/chat/${widgetKey}/messages`,
      headers: {
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type, x-visitor-token",
      },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe(SHOP);
    expect(res.headers["access-control-allow-headers"]).toBe("Content-Type, X-Visitor-Token");
    expect(String(res.headers["access-control-allow-methods"])).toContain("POST");
    expect(String(res.headers.vary)).toContain("Origin");
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("preflight com Origin recusado não ecoa nada", async () => {
    const res = await call({
      method: "OPTIONS",
      url: `/api/public/chat/${widgetKey}/session`,
      origin: "https://atacante.com",
      headers: { "access-control-request-method": "POST" },
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("a resposta da rota ecoa a origem aceita e expõe o X-Visitor-Token", async () => {
    const res = await session(widgetKey, { ip: freshIp() });
    expect(res.headers["access-control-allow-origin"]).toBe(SHOP);
    expect(String(res.headers["access-control-expose-headers"])).toContain("X-Visitor-Token");
    expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    expect(String(res.headers.vary)).toContain("Origin");
  });
});

describe("GET /api/public/page/:slug", () => {
  it("página ativa → dados para montar a tela; inexistente ou encerrada → 404", async () => {
    const res = await call({ method: "GET", url: "/api/public/page/loja-teste", origin: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      publicKey: pageKey,
      title: "Fale com a loja",
      description: "Respondemos já",
      color: null,
    });
    expect(
      (await call({ method: "GET", url: "/api/public/page/nao-tem", origin: null })).statusCode,
    ).toBe(404);
    expect(
      (await call({ method: "GET", url: `/api/public/page/${closedSlug}`, origin: null }))
        .statusCode,
    ).toBe(404);
  });
});

describe("scripts públicos", () => {
  it("/widget.js e /page.js (também em /api/public/) saem como JS com cache curto, sem sessão", async () => {
    for (const url of ["/widget.js", "/page.js", "/api/public/widget.js", "/api/public/page.js"]) {
      const res = await call({ method: "GET", url, origin: null });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toMatch(/^(text|application)\/javascript/);
      expect(res.headers["cache-control"]).toBe("public, max-age=300");
      expect(res.headers["access-control-allow-credentials"]).toBeUndefined();
    }
  });
});

describe("resposta chegando ao visitante", () => {
  it("o evento `enviada` chega pelo WebSocket público (o deliver do canal web não faz nada)", async () => {
    const token = await newVisitor();
    const { conversationId } = (await send(token, { text: "quero saber" })).json();
    await s.app().listen({ port: 0, host: "127.0.0.1" });
    const port = (s.app().server.address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/public/ws?inbox=${widgetKey}`, {
      headers: { origin: SHOP },
    });
    const frames: { type: string; payload?: Record<string, unknown> }[] = [];
    ws.on("message", (raw) => frames.push(JSON.parse(String(raw))));
    await new Promise((r) => ws.once("open", r));
    ws.send(JSON.stringify({ type: "auth", token }));
    const until = async (check: () => boolean) => {
      const end = Date.now() + 3000;
      while (!check()) {
        if (Date.now() > end) throw new Error("tempo esgotado");
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until(() => frames.some((f) => f.type === "ready"));
    const db = scoped(s.db(), o.workspaceId());
    const out = await db.messages.insertOutbound({
      conversationId,
      inboxId: widgetId,
      author: "bot",
      text: "Resposta do bot",
    });
    const sent = await db.messages.setSendStatus(out.id, "enviada");
    await publishEvent(
      valkey,
      {
        type: "message.updated",
        workspaceId: o.workspaceId(),
        payload: { conversationId, message: JSON.parse(JSON.stringify(sent)) },
      },
      channel,
    );
    await until(() => frames.some((f) => f.type === "message"));
    expect(frames.find((f) => f.type === "message")?.payload).toMatchObject({
      id: out.id,
      text: "Resposta do bot",
      author: "atendente",
    });
    ws.close();
  });
});
