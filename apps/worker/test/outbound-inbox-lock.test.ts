import { randomBytes } from "node:crypto";
import { type Channel, createChannelRegistry } from "@botbot/channels";
import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import {
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  enqueueOutbound,
  eventsChannel,
  type PipelineQueues,
} from "@botbot/queue";
import type { Redis } from "ioredis";
import { pino } from "pino";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { loadEnv } from "../src/env.ts";
import { DEFAULT_TIMING, type PipelineDeps } from "../src/pipeline/deps.ts";
import { createTurnAborts } from "../src/pipeline/events.ts";
import { inboxSendLockKey } from "../src/pipeline/lock.ts";
import {
  OUTBOUND_CONCURRENCY,
  type PipelineWorkers,
  startPipelineWorkers,
} from "../src/pipeline/workers.ts";
import { valkeyUrl } from "./helpers.ts";

const t = useTestDb();

/** Valkey banco 13 (testes), com prefixo próprio limpo no fim. */
const url = (() => {
  const u = new URL(valkeyUrl());
  u.pathname = "/13";
  return u.toString();
})();
const prefix = `botbot-test-inboxlock-${randomBytes(4).toString("hex")}`;
const lockPrefix = `${prefix}:lock`;
let valkey: Redis;
let queues: PipelineQueues;
let pipeline: PipelineWorkers | null = null;

type Span = { text: string; inboxId: string; start: number; end: number };

beforeAll(() => {
  valkey = createValkey(url);
  queues = createPipelineQueues(url, prefix);
});

afterEach(async () => {
  await pipeline?.close();
  pipeline = null;
});

afterAll(async () => {
  await queues.outbound.obliterate({ force: true });
  await closePipelineQueues(queues);
  let cursor = "0";
  do {
    const [next, found] = await valkey.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
    if (found.length > 0) await valkey.del(...found);
    cursor = next;
  } while (cursor !== "0");
  await valkey.quit();
});

/** Canal falso: cada entrega demora `delayFor(texto)` ms e fica registrada com início e fim. */
async function start(delayFor: (text: string) => number) {
  const spans: Span[] = [];
  const channel: Channel = {
    kind: "whatsapp_qr",
    deliver: async ({ inbox, message }) => {
      const span = { text: message.text ?? "", inboxId: inbox.id, start: Date.now(), end: 0 };
      spans.push(span);
      await new Promise((r) => setTimeout(r, delayFor(span.text)));
      span.end = Date.now();
      return { externalId: null };
    },
  };
  const deps = {
    db: t.db(),
    log: pino({ level: "silent" }),
    valkey,
    queues,
    eventsChannel: eventsChannel(prefix),
    channels: createChannelRegistry([channel]),
    lockPrefix,
    timing: { ...DEFAULT_TIMING, lockTtlMs: 1_000, lockRenewMs: 300, lockRetryMs: 50 },
    aborts: createTurnAborts(),
    now: () => new Date(),
  } as unknown as PipelineDeps;
  pipeline = await startPipelineWorkers(deps, url, { prefix });
  return spans;
}

async function seedInbox(s: ReturnType<typeof scoped>, name: string, phone: string) {
  const inbox = await s.inboxes.insert({ name, channel: "whatsapp_qr", mode: "humano" });
  return { inbox, conversation: await conversationFor(s, inbox.id, phone) };
}

async function conversationFor(s: ReturnType<typeof scoped>, inboxId: string, phone: string) {
  const contact = await s.contacts.upsertByExternalId(inboxId, phone, {});
  return s.conversations.insert({ inboxId, contactId: contact.id, state: "humano" });
}

const outbound = (
  s: ReturnType<typeof scoped>,
  conv: { id: string; inboxId: string },
  text: string,
) =>
  s.messages.insertOutbound({
    conversationId: conv.id,
    inboxId: conv.inboxId,
    author: "human",
    kind: "text",
    text,
  });

async function waitAllSent(s: ReturnType<typeof scoped>, ids: string[], timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const rows = await Promise.all(ids.map((id) => s.messages.get(id)));
    if (rows.every((r) => r?.sendStatus === "enviada")) return;
    if (Date.now() > deadline) {
      throw new Error(`não saiu a tempo: ${rows.map((r) => r?.sendStatus).join(",")}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("outbound: uma caixa enviando não segura as outras", () => {
  it("padrão de 10 envios em paralelo; OUTBOUND_CONCURRENCY no ambiente troca (1–100)", () => {
    expect(OUTBOUND_CONCURRENCY).toBe(10);
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5432/x",
      VALKEY_URL: "redis://localhost:6379",
      BOTBOT_MASTER_KEY: "abc",
    };
    expect(loadEnv(base).OUTBOUND_CONCURRENCY).toBe(10);
    expect(loadEnv({ ...base, OUTBOUND_CONCURRENCY: "3" }).OUTBOUND_CONCURRENCY).toBe(3);
    expect(() => loadEnv({ ...base, OUTBOUND_CONCURRENCY: "0" })).toThrow(/OUTBOUND_CONCURRENCY/);
    expect(() => loadEnv({ ...base, OUTBOUND_CONCURRENCY: "abc" })).toThrow(/OUTBOUND_CONCURRENCY/);
  });

  it("caixa A digitando uma resposta longa não atrasa a caixa B", async () => {
    const ws = await makeWorkspace(t.db());
    const s = scoped(t.db(), ws.id);
    const a = await seedInbox(s, "A", "+5511900000001");
    const b = await seedInbox(s, "B", "+5511900000002");
    const spans = await start((text) => (text === "longa" ? 1_500 : 20));
    const longa = await outbound(s, a.conversation, "longa");
    await enqueueOutbound(queues.outbound, { workspaceId: ws.id, messageId: longa.id });
    // Espera a caixa A começar a "digitar" antes de chegar a mensagem da caixa B.
    while (!spans.some((x) => x.text === "longa")) await new Promise((r) => setTimeout(r, 10));
    const curta = await outbound(s, b.conversation, "curta");
    await enqueueOutbound(queues.outbound, { workspaceId: ws.id, messageId: curta.id });
    await waitAllSent(s, [longa.id, curta.id]);
    const longSpan = spans.find((x) => x.text === "longa");
    const shortSpan = spans.find((x) => x.text === "curta");
    expect(shortSpan?.end).toBeLessThan(longSpan?.end ?? 0);
  });

  it("mesma caixa: nunca duas entregas juntas; a conversa sai na ordem de criação", async () => {
    const ws = await makeWorkspace(t.db());
    const s = scoped(t.db(), ws.id);
    const a = await seedInbox(s, "A", "+5511900000003");
    const other = await conversationFor(s, a.inbox.id, "+5511900000004");
    const spans = await start(() => 150);
    const m1 = await outbound(s, a.conversation, "m1");
    const m2 = await outbound(s, a.conversation, "m2");
    const m3 = await outbound(s, a.conversation, "m3");
    const o1 = await outbound(s, other, "o1");
    // Jobs na ordem contrária à de criação: a ordem vem das mensagens, não da fila.
    for (const m of [m3, m2, o1, m1]) {
      await enqueueOutbound(queues.outbound, { workspaceId: ws.id, messageId: m.id });
    }
    await waitAllSent(s, [m1.id, m2.id, m3.id, o1.id]);
    expect(spans.filter((x) => x.text.startsWith("m")).map((x) => x.text)).toEqual([
      "m1",
      "m2",
      "m3",
    ]);
    const sorted = [...spans].sort((x, y) => x.start - y.start);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]?.start).toBeGreaterThanOrEqual(sorted[i - 1]?.end ?? Infinity);
    }
  });

  it("trava deixada por um worker que morreu solta a caixa no fim do TTL", async () => {
    const ws = await makeWorkspace(t.db());
    const s = scoped(t.db(), ws.id);
    const a = await seedInbox(s, "A", "+5511900000005");
    // Outro worker pegou a trava e morreu: ninguém renova, ela expira em 800 ms.
    await valkey.set(inboxSendLockKey(lockPrefix, a.inbox.id), "morto", "PX", 800);
    const spans = await start(() => 10);
    const m = await outbound(s, a.conversation, "depois");
    const at = Date.now();
    await enqueueOutbound(queues.outbound, { workspaceId: ws.id, messageId: m.id });
    await waitAllSent(s, [m.id]);
    expect(spans[0]?.start).toBeGreaterThanOrEqual(at + 700);
    expect(await valkey.exists(inboxSendLockKey(lockPrefix, a.inbox.id))).toBe(0);
  });
});
