import { randomBytes } from "node:crypto";
import { scoped } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import {
  type BotbotEvent,
  createValkey,
  publishWhatsappCommand,
  subscribeWhatsappCommands,
  type WhatsappCommand,
  whatsappCommandsChannel,
} from "@botbot/queue";
import { pino } from "pino";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { usePostgresAuthState } from "../src/auth-state.ts";
import { handleCommand, resumeSessions } from "../src/commands.ts";
import { REASONS, SessionManager } from "../src/session-manager.ts";
import { fakeClock, fakeFactory } from "./fake-socket.ts";
import { makeWhatsappInbox, testKeys, valkeyTestUrl } from "./helpers.ts";

const t = useTestDb();
const keys = testKeys();
const log = pino({ level: "silent" });

function setup() {
  const events: BotbotEvent[] = [];
  const factory = fakeFactory();
  const clock = fakeClock();
  const manager = new SessionManager({
    db: t.db(),
    keys,
    valkey: {
      publish: async (_ch: string, raw: string) => {
        events.push(JSON.parse(raw) as BotbotEvent);
        return 1;
      },
    } as never,
    eventsChannel: "teste:events",
    createSocket: factory.create,
    log,
    timers: clock.timers,
  });
  return { manager, events, factory, clock };
}

async function config(workspaceId: string, inboxId: string) {
  const row = await scoped(t.db(), workspaceId).inboxes.get(inboxId);
  return row?.config ?? {};
}

async function sessionRows(workspaceId: string, inboxId: string) {
  return scoped(t.db(), workspaceId).whatsappAuth.count(inboxId);
}

let env: ReturnType<typeof setup>;
beforeEach(() => {
  env = setup();
});

describe("SessionManager", () => {
  it("QR emitido vira evento whatsapp.qr e a caixa fica aguardando_leitura", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    expect(await env.manager.start(inbox.id)).toBe(true);
    env.factory.last().qr("2@abc");
    await env.manager.idle();

    expect(env.events).toContainEqual({
      type: "whatsapp.qr",
      workspaceId,
      payload: { inboxId: inbox.id, qr: "2@abc" },
    });
    expect((await config(workspaceId, inbox.id)).status).toBe("aguardando_leitura");
    expect(env.manager.status(inbox.id)).toBe("aguardando_leitura");
    const updated = env.events.find((e) => e.type === "inbox.updated");
    expect(updated?.workspaceId).toBe(workspaceId);
    expect(updated?.payload.inbox).toMatchObject({
      id: inbox.id,
      config: { status: "aguardando_leitura" },
    });
    expect(updated?.payload.inbox).not.toHaveProperty("workspaceId");
  });

  it("com telefone pede o código de pareamento no lugar do QR", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id, { pairingPhone: "+5511988887777" });
    env.factory.last().qr();
    env.factory.last().qr();
    await env.manager.idle();

    expect(env.factory.last().pairingRequests).toEqual(["5511988887777"]);
    expect(env.events.filter((e) => e.type === "whatsapp.qr")).toHaveLength(0);
    expect(env.events).toContainEqual({
      type: "whatsapp.pairing_code",
      workspaceId,
      payload: { inboxId: inbox.id, code: "ABCD1234" },
    });
  });

  it("conexão aberta → conectado com número e nome, sessão gravada", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().qr();
    env.factory.last().open("+5511999990000", "Padaria");
    await env.manager.idle();

    expect(await config(workspaceId, inbox.id)).toMatchObject({
      status: "conectado",
      phone: "+5511999990000",
      displayName: "Padaria",
      statusReason: null,
    });
    expect(await sessionRows(workspaceId, inbox.id)).toBeGreaterThan(0);
  });

  it("connectedSocket: só devolve o socket com a conexão aberta, do workspace da caixa", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    expect(env.manager.connectedSocket(inbox.id)).toBeNull();
    await env.manager.start(inbox.id);
    env.factory.last().qr();
    await env.manager.idle();
    expect(env.manager.connectedSocket(inbox.id)).toBeNull();
    env.factory.last().open("+5511999990009");
    await env.manager.idle();
    expect(env.manager.connectedSocket(inbox.id)).toEqual({
      socket: env.factory.last(),
      workspaceId,
    });
    env.factory.last().close(428);
    await env.manager.idle();
    expect(env.manager.connectedSocket(inbox.id)).toBeNull();
    await env.manager.stop(inbox.id);
  });

  it("queda comum → reconectando com esperas 1 s, 2 s, 5 s, 15 s, 60 s e depois 60 s", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().open("+5511999990002");
    await env.manager.idle();

    for (let i = 0; i < 7; i++) {
      env.factory.last().close(428);
      await env.manager.idle();
      expect(env.manager.status(inbox.id)).toBe("reconectando");
      expect(env.clock.pendingCount()).toBe(1);
      env.clock.fire();
    }
    expect(env.clock.delays).toEqual([1000, 2000, 5000, 15_000, 60_000, 60_000, 60_000]);
    expect(env.factory.sockets).toHaveLength(8);
    expect((await config(workspaceId, inbox.id)).status).toBe("reconectando");

    // Abriu de novo: a espera volta para 1 s.
    env.factory.last().open("+5511999990002");
    await env.manager.idle();
    expect((await config(workspaceId, inbox.id)).status).toBe("conectado");
    env.factory.last().close(408);
    await env.manager.idle();
    expect(env.clock.delays.at(-1)).toBe(1000);
  });

  it("restartRequired (515) depois do pareamento abre outro socket na hora", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().qr();
    env.factory.last().open("+5511999990003");
    env.factory.last().close(515);
    await env.manager.idle();
    expect(env.factory.sockets).toHaveLength(2);
    expect(env.clock.delays).toEqual([]);
  });

  it("loggedOut → desconectado com motivo, sessão apagada, sem nova tentativa", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().open("+5511999990004");
    await env.manager.idle();
    expect(await sessionRows(workspaceId, inbox.id)).toBeGreaterThan(0);

    env.factory.last().close(401);
    await env.manager.idle();
    expect(await config(workspaceId, inbox.id)).toMatchObject({
      status: "desconectado",
      statusReason: REASONS.loggedOut,
    });
    expect(await sessionRows(workspaceId, inbox.id)).toBe(0);
    expect(env.clock.pendingCount()).toBe(0);
    expect(env.factory.sockets).toHaveLength(1);
    expect(env.manager.status(inbox.id)).toBeNull();
  });

  it.each([403, 402])(
    "código de banimento %i → banido, sessão apagada, sem nova tentativa",
    async (code) => {
      const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
      await env.manager.start(inbox.id);
      env.factory.last().open("+5511999990005");
      env.factory.last().close(code);
      await env.manager.idle();
      expect(await config(workspaceId, inbox.id)).toMatchObject({
        status: "banido",
        statusReason: REASONS.banned,
      });
      expect(await sessionRows(workspaceId, inbox.id)).toBe(0);
      expect(env.clock.pendingCount()).toBe(0);
      expect(env.factory.sockets).toHaveLength(1);
    },
  );

  it("QR que ninguém leu e a conexão fecha → desconectado, sem gerar QR para sempre", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().qr();
    env.factory.last().close(408);
    await env.manager.idle();
    expect(await config(workspaceId, inbox.id)).toMatchObject({
      status: "desconectado",
      statusReason: REASONS.qrExpired,
    });
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("logout sai do WhatsApp e apaga a sessão", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    const socket = env.factory.last();
    socket.open("+5511999990006");
    await env.manager.idle();

    await env.manager.logout(inbox.id);
    expect(socket.loggedOut).toBe(true);
    expect(socket.ended).toBe(true);
    expect(await sessionRows(workspaceId, inbox.id)).toBe(0);
    expect(await config(workspaceId, inbox.id)).toMatchObject({
      status: "desconectado",
      phone: null,
      displayName: null,
    });
    // Eventos atrasados do socket antigo não ressuscitam nada.
    socket.close(428);
    await env.manager.idle();
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("disconnect desliga sem apagar a sessão; connect religa sem QR", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().open("+5511999990007");
    await env.manager.idle();

    await env.manager.stop(inbox.id);
    expect(env.factory.last().ended).toBe(true);
    expect((await config(workspaceId, inbox.id)).status).toBe("desconectado");
    expect(await sessionRows(workspaceId, inbox.id)).toBeGreaterThan(0);

    await env.manager.start(inbox.id);
    // O socket novo recebe as credenciais gravadas (já pareado).
    expect(env.factory.last().auth.creds.me?.id).toBe("5511999990007:3@s.whatsapp.net");
  });

  it("mesmo número já conectado em outra caixa → a segunda fica desconectada com o motivo", async () => {
    const a = await makeWhatsappInbox(t.db());
    const b = await makeWhatsappInbox(t.db());
    await env.manager.start(a.inbox.id);
    env.factory.last().open("+5511999990008");
    await env.manager.idle();

    await env.manager.start(b.inbox.id);
    const second = env.factory.last();
    second.open("+5511999990008");
    await env.manager.idle();

    expect(await config(b.workspaceId, b.inbox.id)).toMatchObject({
      status: "desconectado",
      statusReason: "Este número já está conectado em outra caixa",
      phone: null,
    });
    expect(second.loggedOut).toBe(true);
    expect(await sessionRows(b.workspaceId, b.inbox.id)).toBe(0);
    // A primeira continua conectada.
    expect((await config(a.workspaceId, a.inbox.id)).status).toBe("conectado");
    expect(env.manager.status(a.inbox.id)).toBe("conectado");
  });

  it("start recusa caixa que não é whatsapp_qr", async () => {
    const { workspaceId } = await makeWhatsappInbox(t.db());
    const widget = await scoped(t.db(), workspaceId).inboxes.insert({
      name: "W",
      channel: "widget",
    });
    expect(await env.manager.start(widget.id)).toBe(false);
    expect(env.factory.sockets).toHaveLength(0);
  });
});

describe("comandos concorrentes na mesma caixa", () => {
  const alive = () => env.factory.sockets.filter((s) => !s.ended && !s.closed);

  it("start + start ao mesmo tempo → um socket só vivo, o outro fechado", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    await Promise.all([env.manager.start(inbox.id), env.manager.start(inbox.id)]);
    await env.manager.idle();
    expect(env.factory.sockets).toHaveLength(2);
    expect(alive()).toHaveLength(1);
    expect(alive()[0]).toBe(env.factory.last());

    await env.manager.closeAll();
    expect(alive()).toHaveLength(0);
  });

  it("start + logout ao mesmo tempo → termina desconectada, sem socket aberto e sem sessão", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await env.manager.start(inbox.id);
    env.factory.last().open("+5511999990020");
    await env.manager.idle();
    expect(await sessionRows(workspaceId, inbox.id)).toBeGreaterThan(0);

    await Promise.all([env.manager.start(inbox.id), env.manager.logout(inbox.id)]);
    await env.manager.idle();
    expect(alive()).toHaveLength(0);
    expect(env.manager.status(inbox.id)).toBeNull();
    expect(await sessionRows(workspaceId, inbox.id)).toBe(0);
    expect((await config(workspaceId, inbox.id)).status).toBe("desconectado");
    expect(env.clock.pendingCount()).toBe(0);
  });

  it("queda da sessão antiga tratada depois de um start novo → nenhuma espera na órfã", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    // Segura a gravação do status "reconectando" até o start novo terminar.
    let gate: (() => void) | null = null;
    let held: Promise<void> | null = null;
    const manager = new SessionManager({
      db: t.db(),
      keys,
      valkey: {
        publish: async (_ch: string, raw: string) => {
          if (raw.includes('"reconectando"') && !held) {
            held = new Promise<void>((resolve) => {
              gate = resolve;
            });
            await held;
          }
          return 1;
        },
      } as never,
      eventsChannel: "teste:events",
      createSocket: env.factory.create,
      log,
      timers: env.clock.timers,
    });
    await manager.start(inbox.id);
    const old = env.factory.last();
    old.open("+5511999990021");
    await manager.idle();

    old.close(428);
    while (!gate) await new Promise((r) => setTimeout(r, 5));
    await manager.start(inbox.id);
    (gate as () => void)();
    await manager.idle();
    // A sessão antiga já saiu do mapa: dá tempo para o resto do tratamento dela rodar.
    await new Promise((r) => setTimeout(r, 100));
    expect(env.clock.delays).toEqual([]);
    expect(env.clock.pendingCount()).toBe(0);
    expect(alive()).toEqual([env.factory.last()]);
    await manager.closeAll();
  });

  it("closeAll durante um start que ainda está abrindo → nada fica vivo", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    const starting = env.manager.start(inbox.id);
    await env.manager.closeAll();
    await starting;
    await env.manager.idle();
    expect(alive()).toHaveLength(0);
    expect(env.manager.status(inbox.id)).toBeNull();
    // Serviço desligando: comando que chega depois não abre socket.
    expect(await env.manager.start(inbox.id)).toBe(false);
    expect(alive()).toHaveLength(0);
  });

  it("erro num comando não trava a fila da caixa", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    let fail = true;
    const create = env.factory.create;
    const manager = new SessionManager({
      db: t.db(),
      keys,
      valkey: { publish: async () => 1 } as never,
      eventsChannel: "teste:events",
      createSocket: (input) => {
        if (fail) {
          fail = false;
          throw new Error("fábrica falhou");
        }
        return create(input);
      },
      log,
      timers: env.clock.timers,
    });
    const results = await Promise.allSettled([manager.start(inbox.id), manager.start(inbox.id)]);
    expect(results[0]?.status).toBe("rejected");
    expect(results[1]).toEqual({ status: "fulfilled", value: true });
    expect(alive()).toHaveLength(1);
    await manager.closeAll();
  });

  it("caixas diferentes seguem em paralelo: logout travado numa não segura a outra", async () => {
    const a = await makeWhatsappInbox(t.db());
    const b = await makeWhatsappInbox(t.db());
    await env.manager.start(a.inbox.id);
    const socketA = env.factory.last();
    socketA.open("+5511999990022");
    await env.manager.idle();
    let release: () => void = () => {};
    socketA.logout = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });

    const loggingOut = env.manager.logout(a.inbox.id);
    expect(await env.manager.start(b.inbox.id)).toBe(true);
    expect(env.manager.status(b.inbox.id)).not.toBeNull();
    release();
    await loggingOut;
    expect(env.manager.status(a.inbox.id)).toBeNull();
  });
});

describe("mensagens e agenda do socket", () => {
  function withHandlers() {
    const calls: string[] = [];
    let failNext = false;
    const factory = fakeFactory();
    const manager = new SessionManager({
      db: t.db(),
      keys,
      valkey: { publish: async () => 1 } as never,
      eventsChannel: "teste:events",
      createSocket: factory.create,
      log,
      timers: fakeClock().timers,
      onSocket: {
        upsert: async (inboxId, ev) => {
          if (failNext) {
            failNext = false;
            throw new Error("falhou");
          }
          calls.push(`upsert:${inboxId}:${ev.messages.map((m) => m.key.id).join(",")}`);
        },
        contacts: async (inboxId, contacts) => {
          calls.push(`contacts:${inboxId}:${contacts.map((c) => c.id).join(",")}`);
        },
      },
    });
    return { calls, factory, manager, failOnce: () => (failNext = true) };
  }

  it("messages.upsert, contacts.upsert e contacts.update vão para os handlers, na ordem", async () => {
    const { calls, factory, manager } = withHandlers();
    const { inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    const socket = factory.last();
    socket.emit("contacts.upsert", [{ id: "1@s.whatsapp.net", name: "A" }]);
    socket.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "M1" } }] });
    socket.emit("contacts.update", [{ id: "2@s.whatsapp.net", name: "B" }]);
    await manager.idle();
    expect(calls).toEqual([
      `contacts:${inbox.id}:1@s.whatsapp.net`,
      `upsert:${inbox.id}:M1`,
      `contacts:${inbox.id}:2@s.whatsapp.net`,
    ]);
  });

  it("eventos de um socket antigo (depois de religar) são ignorados", async () => {
    const { calls, factory, manager } = withHandlers();
    const { inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    const old = factory.last();
    await manager.stop(inbox.id);
    await manager.start(inbox.id);
    old.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "VELHA" } }] });
    factory.last().emit("messages.upsert", { type: "notify", messages: [{ key: { id: "NOVA" } }] });
    await manager.idle();
    expect(calls).toEqual([`upsert:${inbox.id}:NOVA`]);
  });

  it("erro no handler não trava os próximos eventos", async () => {
    const { calls, factory, manager, failOnce } = withHandlers();
    const { inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    failOnce();
    factory.last().emit("messages.upsert", { type: "notify", messages: [{ key: { id: "A" } }] });
    factory.last().emit("messages.upsert", { type: "notify", messages: [{ key: { id: "B" } }] });
    await manager.idle();
    expect(calls).toEqual([`upsert:${inbox.id}:B`]);
  });
});

describe("config da caixa", () => {
  it("PATCH do config preserva status, número, nome e motivo escritos pelo serviço", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const s = scoped(t.db(), workspaceId);
    await s.inboxes.mergeConfig(inbox.id, {
      status: "conectado",
      phone: "+5511999990009",
      displayName: "Loja",
      statusReason: null,
    });
    const row = await s.inboxes.update(inbox.id, {
      config: {
        maxSendsPerHour: 50,
        audience: "lista",
        allowList: ["+5511911112222"],
        status: "banido",
      },
    });
    expect(row?.config).toEqual({
      maxSendsPerHour: 50,
      audience: "lista",
      allowList: ["+5511911112222"],
      status: "conectado",
      phone: "+5511999990009",
      displayName: "Loja",
    });
  });
});

describe("comandos", () => {
  it("boot religa só as caixas whatsapp_qr ativas com sessão", async () => {
    const withSession = await makeWhatsappInbox(t.db());
    const auth = await usePostgresAuthState(
      { db: t.db(), keys, workspaceId: withSession.workspaceId },
      withSession.inbox.id,
    );
    await auth.saveCreds();
    const closed = await makeWhatsappInbox(t.db());
    const closedAuth = await usePostgresAuthState(
      { db: t.db(), keys, workspaceId: closed.workspaceId },
      closed.inbox.id,
    );
    await closedAuth.saveCreds();
    await scoped(t.db(), closed.workspaceId).inboxes.update(closed.inbox.id, {
      status: "encerrada",
    });
    await makeWhatsappInbox(t.db()); // sem sessão

    const started: string[] = [];
    const n = await resumeSessions({
      db: t.db(),
      log,
      manager: {
        start: async (id: string) => {
          started.push(id);
          return true;
        },
      },
    });
    expect(started).toContain(withSession.inbox.id);
    expect(started).not.toContain(closed.inbox.id);
    expect(n).toBe(started.length);
  });

  it("comando de caixa de outro workspace é ignorado", async () => {
    const { inbox } = await makeWhatsappInbox(t.db());
    const other = await makeWhatsappInbox(t.db());
    const ok = await handleCommand(
      { db: t.db(), log, manager: env.manager },
      { type: "connect", workspaceId: other.workspaceId, inboxId: inbox.id },
    );
    expect(ok).toBe(false);
    expect(env.factory.sockets).toHaveLength(0);
  });

  it("comandos chegam pelo Valkey (banco 13) e mexem na sessão", async () => {
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    const valkey = createValkey(valkeyTestUrl());
    const channel = whatsappCommandsChannel(`teste-${randomBytes(4).toString("hex")}`);
    const seen: WhatsappCommand[] = [];
    const sub = await subscribeWhatsappCommands(
      valkey,
      async (cmd) => {
        await handleCommand({ db: t.db(), log, manager: env.manager }, cmd);
        seen.push(cmd);
      },
      channel,
    );
    try {
      await valkey.publish(channel, "lixo");
      await valkey.publish(
        channel,
        JSON.stringify({ type: "pair", workspaceId, inboxId: inbox.id, phone: "123" }),
      );
      await publishWhatsappCommand(
        valkey,
        { type: "pair", workspaceId, inboxId: inbox.id, phone: "+5511988880000" },
        channel,
      );
      await expect.poll(() => seen.length).toBe(1);
      env.factory.last().qr();
      await env.manager.idle();
      expect(env.factory.last().pairingRequests).toEqual(["5511988880000"]);

      await publishWhatsappCommand(
        valkey,
        { type: "logout", workspaceId, inboxId: inbox.id },
        channel,
      );
      await expect.poll(() => seen.length).toBe(2);
      expect(env.manager.status(inbox.id)).toBeNull();
      expect((await config(workspaceId, inbox.id)).status).toBe("desconectado");
    } finally {
      await sub.close();
      await valkey.quit();
    }
  });
});

afterAll(async () => {
  await env?.manager.closeAll();
});
