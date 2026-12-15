import { randomBytes, randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import {
  ChannelDeliveryFailedError,
  ChannelRateLimitedError,
  DELIVERY_FAILED,
  reserveSends,
  SEND_RESPONSE_TIMEOUT_MS,
  SEND_WINDOW_MS,
  waMessageId,
  whatsappChannel,
  whatsappSendsKey,
} from "@botbot/channels";
import { scoped } from "@botbot/db";
import { useTestDb } from "@botbot/db/testing";
import type { FileStore } from "@botbot/files";
import {
  eventsChannel,
  subscribeWhatsappSends,
  type WhatsappSendRequest,
  whatsappSendChannel,
} from "@botbot/queue";
import type { AuthenticationState, WAMessage } from "baileys";
import { Redis } from "ioredis";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleUpsert, type InboundDeps } from "../src/inbound.ts";
import { createOutboundSender, jidFor, type OutboundSender } from "../src/outbound.ts";
import { FakeSocket } from "./fake-socket.ts";
import { makeWhatsappInbox, testKeys, valkeyTestUrl } from "./helpers.ts";

const t = useTestDb();
const keys = testKeys();
const prefix = `botbot-test-wa-${randomBytes(4).toString("hex")}`;
const PN = "5511988887777";
const E164 = `+${PN}`;
const JID = `${PN}@s.whatsapp.net`;

/** ~`size` caracteres em frases curtas. */
function paragraph(tag: string, size: number): string {
  const words: string[] = [];
  for (let i = 0; words.join(" ").length < size; i++) words.push(`${tag}${i}`);
  return `${words.join(" ")}.`;
}
const LONG = [paragraph("a", 495), paragraph("b", 495), paragraph("c", 495)].join("\n\n");

let valkey: Redis;
let socket: FakeSocket;
let connected: boolean;
let sleeps: number[];
let logs: string[];
let sender: OutboundSender;
let service: { close(): Promise<void> } | null;
const stored = new Map<string, Uint8Array>();
const files: FileStore = {
  put: async (key, bytes) => {
    stored.set(key, bytes);
  },
  get: async (key) => {
    const f = stored.get(key);
    if (!f) throw new Error("não existe");
    return f;
  },
  delete: async (key) => {
    stored.delete(key);
  },
};

const log = () =>
  pino(
    { level: "debug" },
    new Writable({
      write(chunk, _enc, done) {
        logs.push(String(chunk));
        done();
      },
    }),
  );

/** Caixa conectada, contato, conversa com uma mensagem recebida e a resposta a enviar. */
async function seed(
  text: string,
  opts: { config?: Record<string, unknown>; mediaId?: string } = {},
) {
  const { workspaceId, inbox } = await makeWhatsappInbox(t.db());
  const s = scoped(t.db(), workspaceId);
  if (opts.config) await s.inboxes.mergeConfig(inbox.id, opts.config);
  const contact = await s.contacts.upsertByExternalId(inbox.id, E164, { phone: E164 });
  const conversation = await s.conversations.insert({
    inboxId: inbox.id,
    contactId: contact.id,
    state: "bot",
  });
  await s.messages.insertInbound({
    conversationId: conversation.id,
    inboxId: inbox.id,
    kind: "text",
    text: "oi",
    externalId: "IN-1",
  });
  const message = await s.messages.insertOutbound({
    conversationId: conversation.id,
    inboxId: inbox.id,
    author: "bot",
    kind: opts.mediaId ? "image" : "text",
    text,
    mediaId: opts.mediaId ?? null,
  });
  const fresh = async () => {
    const [i, c, ct] = await Promise.all([
      s.inboxes.get(inbox.id),
      s.conversations.get(conversation.id),
      s.contacts.get(contact.id),
    ]);
    if (!i || !c || !ct) throw new Error("seed");
    return { inbox: i, conversation: c, contact: ct };
  };
  const input = async () => ({
    ...(await fresh()),
    message: { id: message.id, text, mediaId: opts.mediaId ?? null },
  });
  return { workspaceId, inbox, s, conversation, message, input };
}

function channel(over: { timeoutMs?: number; now?: () => number } = {}) {
  let r = 0;
  return whatsappChannel({
    db: t.db(),
    valkey,
    eventsChannel: eventsChannel(prefix),
    log: log(),
    prefix,
    // Sorteio que muda a cada chamada (nunca tempo fixo), mas repetível.
    rand: () => {
      r = (r + 0.37) % 1;
      return r;
    },
    ...over,
  });
}

async function startService() {
  service = await subscribeWhatsappSends(
    valkey,
    (request) => sender.handle(request),
    whatsappSendChannel(prefix),
  );
}

beforeAll(() => {
  valkey = new Redis(valkeyTestUrl(), { maxRetriesPerRequest: 1 });
});

beforeEach(() => {
  socket = new FakeSocket({} as AuthenticationState);
  connected = true;
  sleeps = [];
  logs = [];
  service = null;
  sender = createOutboundSender({
    db: t.db(),
    valkey,
    files,
    log: log(),
    prefix,
    sessions: {
      connectedSocket: () => (connected ? { socket, workspaceId: currentWorkspace } : null),
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
});

let currentWorkspace = "";

afterEach(async () => {
  await service?.close();
  await sender.idle();
});

afterAll(async () => {
  let cursor = "0";
  do {
    const [next, found] = await valkey.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
    if (found.length > 0) await valkey.del(...found);
    cursor = next;
  } while (cursor !== "0");
  await valkey.quit();
});

describe("canal WhatsApp: envio humanizado", () => {
  it("resposta longa: 3 partes na ordem, lida antes, digitando por parte, ids gravados", async () => {
    const env = await seed(LONG);
    currentWorkspace = env.workspaceId;
    await startService();
    const wa = channel();
    try {
      const result = await wa.deliver(await env.input());
      const ids = [0, 1, 2].map((i) => waMessageId(env.message.id, i));
      expect(result).toEqual({ externalId: ids[0] });

      // Ordem no WhatsApp: marca como lida, e para cada parte "digitando" → envia → para.
      expect(socket.actions).toEqual([
        "read:IN-1",
        `composing@${JID}`,
        `send:${ids[0]}`,
        `paused@${JID}`,
        `composing@${JID}`,
        `send:${ids[1]}`,
        `paused@${JID}`,
        `composing@${JID}`,
        `send:${ids[2]}`,
        `paused@${JID}`,
      ]);
      expect(socket.sent.map((m) => m.jid)).toEqual([JID, JID, JID]);
      const texts = socket.sent.map((m) => (m.content as { text: string }).text);
      expect(texts.join(" ").split(/\s+/)).toEqual(LONG.split(/\s+/));

      // Esperas: digitando, pausa, digitando, pausa, digitando — dentro dos limites, nunca iguais.
      expect(sleeps).toHaveLength(5);
      const [t0, p0, t1, p1, t2] = sleeps as [number, number, number, number, number];
      for (const typing of [t0, t1, t2]) {
        expect(typing).toBeGreaterThanOrEqual(6000);
        expect(typing).toBeLessThanOrEqual(10_000);
      }
      for (const pause of [p0, p1]) {
        expect(pause).toBeGreaterThanOrEqual(1000);
        expect(pause).toBeLessThanOrEqual(3000);
      }
      expect(new Set(sleeps).size).toBe(5);

      // A mensagem fica com a 1ª parte; as outras viram mensagens `out` enviadas, com o id.
      const rows = (await env.s.messages.listFor(env.conversation.id, { limit: 10 })).filter(
        (m) => m.direction === "out",
      );
      expect(rows.map((m) => m.externalId)).toEqual(ids);
      expect(rows.map((m) => m.text)).toEqual(texts);
      expect(rows[0]?.id).toBe(env.message.id);
      expect(rows.slice(1).map((m) => [m.sendStatus, m.author])).toEqual([
        ["enviada", "bot"],
        ["enviada", "bot"],
      ]);
    } finally {
      await wa.close();
    }
  });

  it("os ids enviados voltam como eco `fromMe` e não viram resposta humana", async () => {
    const env = await seed(LONG);
    currentWorkspace = env.workspaceId;
    await startService();
    const wa = channel();
    try {
      await wa.deliver(await env.input());
    } finally {
      await wa.close();
    }
    const published: unknown[] = [];
    const deps: InboundDeps = {
      db: t.db(),
      keys,
      valkey: {
        publish: async (_c: string, raw: string) => {
          published.push(JSON.parse(raw));
          return 1;
        },
      } as never,
      eventsChannel: "teste:events",
      log: log(),
      now: () => new Date(),
      queues: {
        inbound: { add: async () => ({}) } as never,
        outbound: { add: async () => ({}) } as never,
      },
      files,
      downloadMedia: async () => new Uint8Array(),
    };
    const echoes: WAMessage[] = socket.sent.map((m) => ({
      key: { remoteJid: JID, fromMe: true, id: m.messageId },
      message: m.content as WAMessage["message"],
      messageTimestamp: Math.floor(Date.now() / 1000),
    }));
    await handleUpsert(deps, env.inbox.id, { type: "notify", messages: echoes });
    const all = await env.s.messages.listFor(env.conversation.id, { limit: 20 });
    expect(all.filter((m) => m.author === "human")).toEqual([]);
    expect(all).toHaveLength(4);
    expect((await env.s.conversations.get(env.conversation.id))?.state).toBe("bot");
  });

  it("anexo sai numa parte só, com o texto de legenda (mesmo longo)", async () => {
    const caption = `Segue a foto. ${paragraph("m", 800)}`;
    const env = await seed("Segue a foto");
    const own = await env.s.media.insert({
      fileKey: `media/${randomUUID()}.jpg`,
      mediaType: "image/jpeg",
      sizeBytes: 4,
      filename: "foto.jpg",
    });
    stored.set(own.fileKey, new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    const msg = await env.s.messages.insertOutbound({
      conversationId: env.conversation.id,
      inboxId: env.inbox.id,
      author: "human",
      kind: "image",
      text: caption,
      mediaId: own.id,
    });
    currentWorkspace = env.workspaceId;
    await startService();
    const wa = channel();
    try {
      const base = await env.input();
      await wa.deliver({ ...base, message: { id: msg.id, text: msg.text, mediaId: own.id } });
    } finally {
      await wa.close();
    }
    expect(socket.sent).toHaveLength(1);
    const content = socket.sent[0]?.content as { image: Buffer; caption: string; mimetype: string };
    expect(Buffer.isBuffer(content.image)).toBe(true);
    expect(content.caption).toBe(caption);
    expect((await env.s.messages.get(msg.id))?.text).toBe(caption);
    expect(content.mimetype).toBe("image/jpeg");
  });
});

describe("canal WhatsApp: limite por hora", () => {
  it("201ª mensagem na hora → adiada até abrir vaga, nada enviado nem gravado", async () => {
    const env = await seed("Mais uma resposta");
    currentWorkspace = env.workspaceId;
    await startService();
    const T = 1_800_000_000_000;
    const key = whatsappSendsKey(env.inbox.id, prefix);
    for (let i = 0; i < 200; i++) {
      expect(await reserveSends(valkey, key, [`OLD${i}`], 200, T + i)).toBe(0);
    }
    const wa = channel({ now: () => T + 10_000 });
    try {
      const err = await wa.deliver(await env.input()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ChannelRateLimitedError);
      // A vaga abre quando a mais antiga sai da janela de 1 h.
      expect((err as ChannelRateLimitedError).retryAt.getTime()).toBe(T + SEND_WINDOW_MS);
      expect(socket.sent).toEqual([]);
      const row = await env.s.messages.get(env.message.id);
      expect(row?.externalId).toBeNull();
      expect(row?.sendStatus).toBe("pendente");
      expect(await valkey.zcard(key)).toBe(200);
    } finally {
      await wa.close();
    }

    // Uma hora depois da mais antiga, a mesma mensagem sai.
    const later = channel({ now: () => T + SEND_WINDOW_MS + 1 });
    try {
      expect(await later.deliver(await env.input())).toEqual({
        externalId: waMessageId(env.message.id, 0),
      });
      expect(socket.sent).toHaveLength(1);
    } finally {
      await later.close();
    }
  });

  it("limite da caixa vem do config; o mesmo envio de novo não conta duas vezes", async () => {
    const env = await seed("Oi", { config: { maxSendsPerHour: 2 } });
    const key = whatsappSendsKey(env.inbox.id, prefix);
    const now = Date.now();
    expect(await reserveSends(valkey, key, ["A", "B"], 2, now)).toBe(0);
    expect(await reserveSends(valkey, key, ["A"], 2, now + 1)).toBe(0);
    expect(await reserveSends(valkey, key, ["C"], 2, now + 2)).toBe(now + SEND_WINDOW_MS);
    // Resposta em 3 partes com 1 vaga: espera abrir vaga para as 3 (nunca sai pela metade).
    expect(await reserveSends(valkey, key, ["X", "Y", "Z"], 3, now + 3)).toBe(now + SEND_WINDOW_MS);
    // Contador vazio libera mesmo acima do limite.
    expect(await reserveSends(valkey, `${key}:vazio`, ["1", "2", "3"], 2, now)).toBe(0);
    const wa = channel();
    try {
      await expect(wa.deliver(await env.input())).rejects.toBeInstanceOf(ChannelRateLimitedError);
    } finally {
      await wa.close();
    }
  });
});

describe("canal WhatsApp: falhas", () => {
  it("tempo limite de 60 s por padrão", () => {
    expect(SEND_RESPONSE_TIMEOUT_MS).toBe(60_000);
  });

  it("serviço fora do ar (ninguém ouvindo) → erro na hora, sem nova tentativa", async () => {
    const env = await seed("Oi, tudo bem?");
    const wa = channel();
    try {
      const started = Date.now();
      await expect(wa.deliver(await env.input())).rejects.toBeInstanceOf(
        ChannelDeliveryFailedError,
      );
      expect(Date.now() - started).toBeLessThan(5000);
    } finally {
      await wa.close();
    }
  });

  it("serviço sem resposta pelo tempo limite → erro de envio", async () => {
    const env = await seed("Oi, tudo bem?");
    // Alguém ouve o canal, mas nunca responde.
    const requests: WhatsappSendRequest[] = [];
    service = await subscribeWhatsappSends(
      valkey,
      (r) => void requests.push(r),
      whatsappSendChannel(prefix),
    );
    const wa = channel({ timeoutMs: 300 });
    try {
      await expect(wa.deliver(await env.input())).rejects.toBeInstanceOf(
        ChannelDeliveryFailedError,
      );
      expect(requests).toHaveLength(1);
      // O pedido vence junto com a espera: o serviço não envia atrasado.
      expect(requests[0]?.expiresAt).toBeLessThanOrEqual(Date.now());
    } finally {
      await wa.close();
    }
  });

  it("WhatsApp desconectado → erro na hora", async () => {
    const env = await seed("Oi");
    currentWorkspace = env.workspaceId;
    connected = false;
    await startService();
    const wa = channel();
    try {
      await expect(wa.deliver(await env.input())).rejects.toBeInstanceOf(
        ChannelDeliveryFailedError,
      );
      expect(socket.sent).toEqual([]);
    } finally {
      await wa.close();
    }
  });

  it("falha no meio da resposta longa: o que saiu fica enviado, o resto fica erro", async () => {
    const env = await seed(LONG);
    currentWorkspace = env.workspaceId;
    await startService();
    const ids = [0, 1, 2].map((i) => waMessageId(env.message.id, i));
    socket.failSend = (id) => id === ids[1];
    const wa = channel();
    try {
      // A 1ª parte saiu: a mensagem original é entregue; as seguintes ficam com erro.
      expect(await wa.deliver(await env.input())).toEqual({ externalId: ids[0] });
    } finally {
      await wa.close();
    }
    const rows = (await env.s.messages.listFor(env.conversation.id, { limit: 10 })).filter(
      (m) => m.direction === "out",
    );
    expect(rows.slice(1).map((m) => [m.externalId, m.sendStatus, m.sendError])).toEqual([
      [ids[1], "erro", DELIVERY_FAILED],
      [ids[2], "erro", DELIVERY_FAILED],
    ]);
    expect(socket.sent.map((m) => m.messageId)).toEqual([ids[0]]);
    // "Digitando" não fica preso depois da falha.
    expect(socket.actions.at(-1)).toBe(`paused@${JID}`);

    // Tentar de novo a parte que falhou: sai com o mesmo id (sem dividir de novo).
    socket.failSend = null;
    const retry = rows[1];
    if (!retry) throw new Error("sem parte");
    const again = channel();
    try {
      const base = await env.input();
      expect(
        await again.deliver({
          ...base,
          message: { id: retry.id, text: retry.text, mediaId: null },
        }),
      ).toEqual({ externalId: ids[1] });
    } finally {
      await again.close();
    }
    expect(socket.sent.map((m) => m.messageId)).toEqual([ids[0], ids[1]]);
  });
});

describe("serviço: envio", () => {
  const request = (over: Partial<WhatsappSendRequest> = {}): WhatsappSendRequest => ({
    requestId: randomUUID(),
    workspaceId: currentWorkspace,
    inboxId: randomUUID(),
    to: E164,
    readIds: [],
    mediaId: null,
    parts: [{ id: "3EB0AAAA0000", text: "oi", typingMs: 1500, pauseMs: 0 }],
    expiresAt: Date.now() + 60_000,
    ...over,
  });

  it("parte já enviada não sai de novo (pedido repetido)", async () => {
    currentWorkspace = randomUUID();
    const req = request();
    await sender.handle(req);
    await sender.handle({ ...req, requestId: randomUUID() });
    expect(socket.sent).toHaveLength(1);
    // Na repetição nem mostra "digitando".
    expect(socket.actions.filter((a) => a.startsWith("composing"))).toHaveLength(1);
  });

  it("pedido vencido ou de outro workspace não envia", async () => {
    currentWorkspace = randomUUID();
    await sender.handle(request({ expiresAt: Date.now() - 1 }));
    await sender.handle(request({ workspaceId: randomUUID() }));
    expect(socket.sent).toEqual([]);
  });

  it("jid: número E.164 vira `@s.whatsapp.net`, LID fica como está, o resto é recusado", () => {
    expect(jidFor("+5511988887777")).toBe("5511988887777@s.whatsapp.net");
    expect(jidFor("98765@lid")).toBe("98765@lid");
    expect(jidFor("visitante-123")).toBeNull();
    expect(jidFor("123@g.us")).toBeNull();
  });

  it("log sem texto da mensagem", async () => {
    currentWorkspace = randomUUID();
    await sender.handle(
      request({
        parts: [{ id: "3EB0BBBB0000", text: "segredo-do-cliente", typingMs: 0, pauseMs: 0 }],
      }),
    );
    expect(logs.join("\n")).not.toContain("segredo-do-cliente");
  });
});
