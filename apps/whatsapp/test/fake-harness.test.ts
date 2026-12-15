import { randomBytes } from "node:crypto";
import { scoped } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import { type BotbotEvent, createValkey } from "@botbot/queue";
import type { BaileysEventMap } from "baileys";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";
import { createFakeHarness } from "../src/fake-harness.ts";
import { SessionManager } from "../src/session-manager.ts";
import { makeWhatsappInbox, testKeys, valkeyTestUrl } from "./helpers.ts";

const t = useTestDb();
const keys = testKeys();
const log = pino({ level: "silent" });

function setup() {
  const events: BotbotEvent[] = [];
  const upserts: { inboxId: string; event: BaileysEventMap["messages.upsert"] }[] = [];
  const harness = createFakeHarness({ db: t.db(), log });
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
    createSocket: harness.createSocket,
    log,
    onSocket: {
      upsert: async (inboxId, event) => void upserts.push({ inboxId, event }),
      contacts: async () => {},
    },
  });
  return { harness, manager, events, upserts };
}

async function settle(manager: SessionManager) {
  await new Promise((r) => setImmediate(r));
  await manager.idle();
}

describe("harness falso do WhatsApp (E2E)", () => {
  it("connect mostra QR; scan conecta com o número; inbound chega como mensagem do contato", async () => {
    const { harness, manager, events, upserts } = setup();
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    await settle(manager);
    const qr = events.find((e) => e.type === "whatsapp.qr");
    expect(qr?.payload).toMatchObject({ inboxId: inbox.id });
    expect(String(qr?.payload.qr)).toMatch(/^2@botbot-fake-qr-\d+$/);

    expect(
      await harness.handle({
        type: "scan",
        workspaceId,
        inboxId: inbox.id,
        phone: "+5511987654321",
        name: "Loja E2E",
      }),
    ).toBe(true);
    await settle(manager);
    const config = (await scoped(t.db(), workspaceId).inboxes.get(inbox.id))?.config;
    expect(config).toMatchObject({
      status: "conectado",
      phone: "+5511987654321",
      displayName: "Loja E2E",
    });

    await harness.handle({
      type: "inbound",
      workspaceId,
      inboxId: inbox.id,
      from: "+5511988887777",
      text: "oi",
      name: "Maria",
    });
    await settle(manager);
    expect(upserts).toHaveLength(1);
    const [m] = upserts[0]?.event.messages ?? [];
    expect(upserts[0]?.event.type).toBe("notify");
    expect(m?.key).toMatchObject({ remoteJid: "5511988887777@s.whatsapp.net", fromMe: false });
    expect(m?.key.id).toMatch(/^[0-9A-F]{20}$/);
    expect(m?.message).toEqual({ conversation: "oi" });
    expect(m?.pushName).toBe("Maria");
    await manager.closeAll();
  });

  it("religar com sessão lida abre direto (sem QR); pair devolve o código", async () => {
    const { harness, manager, events } = setup();
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    await settle(manager);
    await harness.handle({ type: "scan", workspaceId, inboxId: inbox.id, phone: "+5511987654321" });
    await settle(manager);
    await manager.stop(inbox.id);
    events.length = 0;
    await manager.start(inbox.id);
    await settle(manager);
    expect(events.some((e) => e.type === "whatsapp.qr")).toBe(false);
    expect(manager.status(inbox.id)).toBe("conectado");

    const other = await makeWhatsappInbox(t.db(), workspaceId);
    await manager.start(other.inbox.id, { pairingPhone: "+5511955554444" });
    await settle(manager);
    expect(events).toContainEqual({
      type: "whatsapp.pairing_code",
      workspaceId,
      payload: { inboxId: other.inbox.id, code: "ABCD1234" },
    });
    await manager.closeAll();
  });

  it("pedido de outro workspace ou de caixa sem socket é ignorado", async () => {
    const { harness, manager } = setup();
    const { inbox } = await makeWhatsappInbox(t.db());
    const alien = await makeWhatsappInbox(t.db());
    expect(
      await harness.handle({
        type: "scan",
        workspaceId: alien.workspaceId,
        inboxId: inbox.id,
        phone: "+5511987654321",
      }),
    ).toBe(false);
    await manager.start(inbox.id);
    await settle(manager);
    expect(
      await harness.handle({
        type: "scan",
        workspaceId: alien.workspaceId,
        inboxId: inbox.id,
        phone: "+5511987654321",
      }),
    ).toBe(false);
    await manager.closeAll();
  });

  it("assina o canal de teste no Valkey (db13, prefixo próprio)", async () => {
    const { harness, manager, upserts } = setup();
    const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
    await manager.start(inbox.id);
    await settle(manager);
    const valkey = createValkey(valkeyTestUrl());
    const channel = `botbot-test-harness-${randomBytes(4).toString("hex")}:whatsapp:test`;
    const sub = await harness.subscribe(valkey, channel);
    try {
      await valkey.publish(channel, "{malformado");
      await valkey.publish(
        channel,
        JSON.stringify({
          type: "inbound",
          workspaceId,
          inboxId: inbox.id,
          from: "+5511988887777",
          text: "pelo canal",
        }),
      );
      const start = Date.now();
      while (upserts.length === 0 && Date.now() - start < 3000) {
        await new Promise((r) => setTimeout(r, 20));
        await manager.idle();
      }
      expect(upserts[0]?.event.messages[0]?.message).toEqual({ conversation: "pelo canal" });
    } finally {
      await sub.close();
      await valkey.quit();
      await manager.closeAll();
    }
  });

  it("WHATSAPP_FAKE_SOCKET só é aceito com NODE_ENV=test", () => {
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5432/x",
      VALKEY_URL: "redis://localhost:6379",
      BOTBOT_MASTER_KEY: "k",
      WHATSAPP_FAKE_SOCKET: "1",
    };
    expect(loadEnv({ ...base, NODE_ENV: "test" }).WHATSAPP_FAKE_SOCKET).toBe(true);
    expect(() => loadEnv({ ...base, NODE_ENV: "development" })).toThrow(/WHATSAPP_FAKE_SOCKET/);
    expect(() => loadEnv({ ...base, NODE_ENV: "production" })).toThrow(/WHATSAPP_FAKE_SOCKET/);
    expect(loadEnv({ ...base, WHATSAPP_FAKE_SOCKET: "" }).WHATSAPP_FAKE_SOCKET).toBe(false);
  });
});
