import { randomBytes } from "node:crypto";
import {
  type BotbotEvent,
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  eventsChannel,
  subscribeEvents,
} from "@botbot/queue";
import { afterAll, beforeAll, expect } from "vitest";
import { valkeyUrl } from "./helpers.ts";

/**
 * Filas reais do BullMQ e canal de eventos com prefixo próprio deste arquivo (nada cruza com o
 * worker de desenvolvimento). Chamar ANTES do `useTestServer`: os `afterAll` rodam em pilha, então
 * o servidor fecha primeiro e a limpeza das chaves vem depois.
 */
export function usePipeline() {
  const tag = `botbot-test-${randomBytes(4).toString("hex")}`;
  const url = valkeyUrl();
  const valkey = createValkey(url);
  const queues = createPipelineQueues(url, tag);
  const channel = eventsChannel(tag);
  const events: BotbotEvent[] = [];
  let sub: { close(): Promise<void> } | null = null;

  beforeAll(async () => {
    sub = await subscribeEvents(valkey, (e) => void events.push(e), channel);
  });

  afterAll(async () => {
    await sub?.close();
    for (const q of [queues.inbound, queues.outbound, queues.timers]) {
      await q.obliterate({ force: true }).catch(() => {});
    }
    await closePipelineQueues(queues);
    let cursor = "0";
    do {
      const [next, keys] = await valkey.scan(cursor, "MATCH", `${tag}*`, "COUNT", 500);
      cursor = next;
      if (keys.length > 0) await valkey.del(...keys);
    } while (cursor !== "0");
    await valkey.quit();
  });

  /** Espera um evento que satisfaça `match` (o pub/sub entrega com atraso). */
  async function waitEvent(match: (e: BotbotEvent) => boolean, timeoutMs = 3000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const hit = events.find(match);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect.fail("evento não chegou");
  }

  return {
    tag,
    valkey,
    queues,
    channel,
    events,
    waitEvent,
    /** Dependências do servidor: mesmo Valkey, canal e filas. */
    serverDeps: {
      realtime: { valkey, eventsChannel: channel },
      pipeline: { queues, groupingWindowMs: 60_000 },
    },
  };
}
