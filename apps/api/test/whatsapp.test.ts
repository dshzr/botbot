import { ingestInbound } from "@botbot/channels";
import { scoped, WHATSAPP_DEFAULTS } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import { createValkey, type WhatsappCommand, whatsappCommandsChannel } from "@botbot/queue";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";
import { useOwner, useTestServer, valkeyUrl, WEB_URL } from "./helpers.ts";
import { usePipeline } from "./pipeline-helpers.ts";

const p = usePipeline();
const commandsChannel = whatsappCommandsChannel(p.tag);
const testChannel = `${p.tag}:whatsapp:test`;
const s = useTestServer({}, { ...p.serverDeps, whatsapp: { commandsChannel, testChannel } });
const o = useOwner(s);

const req = (opts: InjectOptions) =>
  o.req(s.app(), { ...opts, headers: { origin: WEB_URL, ...opts.headers } });
const post = (url: string, payload: object = {}) => req({ method: "POST", url, payload });
const patch = (url: string, payload: object) => req({ method: "PATCH", url, payload });

/** Tudo o que chega nos canais de comando e de teste (assinatura própria). */
const received: { channel: string; body: Record<string, unknown> }[] = [];
const sub = createValkey(valkeyUrl());
beforeAll(async () => {
  sub.on("message", (channel: string, raw: string) => {
    received.push({ channel, body: JSON.parse(raw) });
  });
  await sub.subscribe(commandsChannel, testChannel);
});
afterAll(async () => {
  await sub.quit();
});

async function waitFor(channel: string, match: (b: Record<string, unknown>) => boolean) {
  const start = Date.now();
  while (Date.now() - start < 3000) {
    const hit = received.find((r) => r.channel === channel && match(r.body));
    if (hit) return hit.body;
    await new Promise((r) => setTimeout(r, 20));
  }
  return expect.fail(`nada chegou em ${channel}`);
}

async function newWhatsapp(name = "Zap") {
  const res = await post("/api/inboxes", { name, channel: "whatsapp_qr" });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string; channel: string; config: Record<string, unknown> };
}

let otherInboxId = "";
beforeAll(async () => {
  const other = await makeWorkspace(s.db(), "Outro");
  otherInboxId = (
    await scoped(s.db(), other.id).inboxes.insert({ name: "Alheia", channel: "whatsapp_qr" })
  ).id;
});

describe("WhatsApp: criar a caixa", () => {
  it("POST whatsapp_qr → 201 com os padrões e status desconectado; não conecta sozinho", async () => {
    const before = received.length;
    const inbox = await newWhatsapp();
    expect(inbox.channel).toBe("whatsapp_qr");
    expect(inbox.config).toEqual({ ...WHATSAPP_DEFAULTS, status: "desconectado" });
    await new Promise((r) => setTimeout(r, 150));
    expect(received.slice(before).filter((r) => r.channel === commandsChannel)).toEqual([]);
  });

  it("aceita config válida na criação e ignora os campos do serviço", async () => {
    const res = await post("/api/inboxes", {
      name: "Zap 2",
      channel: "whatsapp_qr",
      config: {
        maxSendsPerHour: 50,
        audience: "lista",
        allowList: ["+55 (11) 98888-7777"],
        status: "conectado",
        phone: "+5511999999999",
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().config).toEqual({
      maxSendsPerHour: 50,
      staleReplyMinutes: WHATSAPP_DEFAULTS.staleReplyMinutes,
      audience: "lista",
      allowList: ["+5511988887777"],
      status: "desconectado",
    });
  });

  it("campos de widget numa caixa WhatsApp → 400", async () => {
    const res = await post("/api/inboxes", {
      name: "Zap 3",
      channel: "whatsapp_qr",
      config: { color: "#fff" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("WhatsApp: comandos", () => {
  it("connect, pair, disconnect e logout publicam o comando certo com 202", async () => {
    const inbox = await newWhatsapp("Comandos");
    const ws = o.workspaceId();
    const expectCmd = async (path: string, body: object, cmd: Partial<WhatsappCommand>) => {
      const res = await post(`/api/inboxes/${inbox.id}/whatsapp/${path}`, body);
      expect(res.statusCode, res.body).toBe(202);
      expect(res.json()).toEqual({ ok: true });
      const got = await waitFor(
        commandsChannel,
        (b) => b.inboxId === inbox.id && b.type === cmd.type,
      );
      expect(got).toEqual({ workspaceId: ws, inboxId: inbox.id, ...cmd });
    };
    await expectCmd("connect", {}, { type: "connect" });
    await expectCmd("pair", { phone: "+5511987654321" }, { type: "pair", phone: "+5511987654321" });
    await expectCmd("disconnect", {}, { type: "disconnect" });
    await expectCmd("logout", {}, { type: "logout" });
  });

  it("telefone inválido no pair → 400 telefone_invalido, sem comando", async () => {
    const inbox = await newWhatsapp("Pair");
    for (const phone of ["11987654321", "+0511987654321", "+55119", "", 5511987654321]) {
      const res = await post(`/api/inboxes/${inbox.id}/whatsapp/pair`, { phone });
      expect(res.statusCode, String(phone)).toBe(400);
      expect(res.json()).toEqual({ error: "telefone_invalido" });
    }
    const none = await post(`/api/inboxes/${inbox.id}/whatsapp/pair`, {});
    expect(none.json()).toEqual({ error: "telefone_invalido" });
    await new Promise((r) => setTimeout(r, 150));
    expect(received.some((r) => r.body.inboxId === inbox.id)).toBe(false);
  });

  it("caixa de outro workspace ou inexistente → 404", async () => {
    for (const id of [otherInboxId, "00000000-0000-4000-8000-000000000000", "nao-uuid"]) {
      for (const path of ["connect", "pair", "disconnect", "logout"]) {
        const res = await post(`/api/inboxes/${id}/whatsapp/${path}`, { phone: "+5511987654321" });
        expect(res.statusCode, `${path} ${id}`).toBe(404);
      }
    }
    await new Promise((r) => setTimeout(r, 150));
    expect(received.some((r) => r.body.inboxId === otherInboxId)).toBe(false);
  });

  it("caixa que não é WhatsApp → 409 canal_errado", async () => {
    const res = await post("/api/inboxes", { name: "Site", channel: "widget" });
    const id = res.json().id;
    for (const path of ["connect", "pair", "disconnect", "logout"]) {
      const r = await post(`/api/inboxes/${id}/whatsapp/${path}`, { phone: "+5511987654321" });
      expect(r.statusCode, path).toBe(409);
      expect(r.json()).toEqual({ error: "canal_errado" });
    }
  });

  it("logout encerra a caixa e fecha as conversas abertas, sem despedida", async () => {
    const inbox = await newWhatsapp("Logout");
    const r = await ingestInbound(
      {
        db: s.db(),
        valkey: p.valkey,
        queues: p.queues,
        eventsChannel: p.channel,
        log: { warn() {} },
        now: () => new Date(),
      },
      {
        workspaceId: o.workspaceId(),
        inboxId: inbox.id,
        externalId: "wa:logout-1",
        contact: { externalId: "5511988887777", name: "Maria" },
        kind: "text",
        text: "oi",
        receivedAt: new Date(),
      },
    );
    const res = await post(`/api/inboxes/${inbox.id}/whatsapp/logout`);
    expect(res.statusCode).toBe(202);
    await waitFor(commandsChannel, (b) => b.inboxId === inbox.id && b.type === "logout");
    const sc = scoped(s.db(), o.workspaceId());
    expect((await sc.inboxes.get(inbox.id))?.status).toBe("encerrada");
    expect((await sc.conversations.get(r.conversationId))?.state).toBe("encerrada");
    const msgs = await sc.messages.listFor(r.conversationId, { limit: 50 });
    expect(msgs.filter((m) => m.direction === "out")).toEqual([]);
    await p.waitEvent(
      (e) =>
        e.type === "inbox.updated" &&
        (e.payload as { inbox: { id: string; status: string } }).inbox.id === inbox.id &&
        (e.payload as { inbox: { status: string } }).inbox.status === "encerrada",
    );
  });

  it("connect e pair em caixa encerrada → 409 caixa_encerrada", async () => {
    const inbox = await newWhatsapp("Fechada");
    expect((await post(`/api/inboxes/${inbox.id}/close`)).statusCode).toBe(200);
    for (const [path, body] of [
      ["connect", {}],
      ["pair", { phone: "+5511987654321" }],
    ] as const) {
      const r = await post(`/api/inboxes/${inbox.id}/whatsapp/${path}`, body);
      expect(r.statusCode, path).toBe(409);
      expect(r.json()).toEqual({ error: "caixa_encerrada" });
    }
  });
});

describe("WhatsApp: PATCH do config", () => {
  it("valida e normaliza; campos do serviço não são sobrescritos", async () => {
    const inbox = await newWhatsapp("Config");
    const sc = scoped(s.db(), o.workspaceId());
    await sc.inboxes.mergeConfig(inbox.id, {
      status: "conectado",
      phone: "+5511900000000",
      displayName: "Loja",
      statusReason: null,
    });
    const res = await patch(`/api/inboxes/${inbox.id}`, {
      config: {
        maxSendsPerHour: 1000,
        staleReplyMinutes: 1440,
        audience: "fora_dos_contatos",
        allowList: ["+55 11 98888-7777", "+1 (415) 555-0100"],
        blockList: [],
        status: "banido",
        phone: "+5500000000000",
        displayName: "Hacker",
        statusReason: "x",
      },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().config).toEqual({
      maxSendsPerHour: 1000,
      staleReplyMinutes: 1440,
      audience: "fora_dos_contatos",
      allowList: ["+5511988887777", "+14155550100"],
      blockList: [],
      status: "conectado",
      phone: "+5511900000000",
      displayName: "Loja",
    });
  });

  it.each([
    [{ maxSendsPerHour: 0 }, "config.maxSendsPerHour"],
    [{ maxSendsPerHour: 1001 }, "config.maxSendsPerHour"],
    [{ maxSendsPerHour: 1.5 }, "config.maxSendsPerHour"],
    [{ staleReplyMinutes: 0 }, "config.staleReplyMinutes"],
    [{ staleReplyMinutes: 1441 }, "config.staleReplyMinutes"],
    [{ audience: "amigos" }, "config.audience"],
    [{ allowList: ["5511988887777"] }, "config.allowList.0"],
    [{ blockList: ["+5511988887777", "+55 11 98888-7777"] }, "config.blockList.1"],
    [
      { allowList: Array.from({ length: 1001 }, (_, i) => `+55119${String(i).padStart(8, "0")}`) },
      "config.allowList",
    ],
    [{ slug: "nao-e-whatsapp" }, "config"],
  ])("config inválido %j → 400 em %s", async (config, path) => {
    const inbox = await newWhatsapp("Inválido");
    const res = await patch(`/api/inboxes/${inbox.id}`, { config });
    expect(res.statusCode, res.body).toBe(400);
    const issues = res.json().issues as { path: string }[];
    expect(
      issues.some((i) => i.path === path),
      JSON.stringify(issues),
    ).toBe(true);
  });
});

describe("WhatsApp: harness de teste", () => {
  it("sem WHATSAPP_FAKE_SOCKET as rotas de teste não existem (404)", async () => {
    const inbox = await newWhatsapp("Sem harness");
    for (const path of ["scan", "inbound"]) {
      const res = await post(`/api/test/whatsapp/${inbox.id}/${path}`, {
        phone: "+5511987654321",
        from: "+5511987654321",
        text: "oi",
      });
      expect(res.statusCode, path).toBe(404);
    }
  });

  it("WHATSAPP_FAKE_SOCKET só é aceito com NODE_ENV=test", () => {
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5432/x",
      BETTER_AUTH_SECRET: "x".repeat(32),
      BOTBOT_MASTER_KEY: "k",
      API_URL: "http://localhost:3001",
      WEB_URL: "http://localhost:3000",
      VALKEY_URL: "redis://localhost:6379",
      WHATSAPP_FAKE_SOCKET: "1",
    };
    expect(loadEnv({ ...base, NODE_ENV: "test" }).WHATSAPP_FAKE_SOCKET).toBe(true);
    expect(() => loadEnv({ ...base, NODE_ENV: "development" })).toThrow(/WHATSAPP_FAKE_SOCKET/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production", SETUP_TOKEN: "x".repeat(16) })).toThrow(
      /WHATSAPP_FAKE_SOCKET/,
    );
    expect(
      loadEnv({ ...base, WHATSAPP_FAKE_SOCKET: "", NODE_ENV: "test" }).WHATSAPP_FAKE_SOCKET,
    ).toBe(false);
  });
});
