import { randomBytes } from "node:crypto";
import {
  type Channel,
  ChannelDeliveryFailedError,
  ChannelRateLimitedError,
  createChannelRegistry,
  DELIVERY_FAILED,
} from "@botbot/channels";
import { scoped } from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import {
  type BotbotEvent,
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  enqueueOutbound,
  eventsChannel,
} from "@botbot/queue";
import { DelayedError, UnrecoverableError } from "bullmq";
import { pino } from "pino";
import { describe, expect, it } from "vitest";
import { DEFAULT_TIMING, type PipelineDeps } from "../src/pipeline/deps.ts";
import { createTurnAborts } from "../src/pipeline/events.ts";
import { processOutbound } from "../src/pipeline/outbound-job.ts";
import { startPipelineWorkers } from "../src/pipeline/workers.ts";
import { valkeyUrl } from "./helpers.ts";

const t = useTestDb();

/** Canal falso da caixa WhatsApp: cada entrega segue o próximo roteiro. */
function setup(script: (() => Promise<{ externalId: string | null }>)[]) {
  const events: BotbotEvent[] = [];
  const channel: Channel = {
    kind: "whatsapp_qr",
    deliver: async () => {
      const next = script.shift();
      if (!next) throw new Error("entrega inesperada");
      return next();
    },
  };
  const deps = {
    db: t.db(),
    log: pino({ level: "silent" }),
    valkey: {
      publish: async (_c: string, raw: string) => {
        events.push(JSON.parse(raw) as BotbotEvent);
        return 1;
      },
      // Trava de envio da caixa sempre livre (o paralelismo é testado no BullMQ de verdade).
      set: async () => "OK",
      eval: async () => 1,
    },
    eventsChannel: "teste:events",
    lockPrefix: "teste:lock",
    timing: DEFAULT_TIMING,
    now: () => new Date(),
    channels: createChannelRegistry([channel]),
  } as unknown as PipelineDeps;
  return { deps, events };
}

async function seed() {
  const ws = await makeWorkspace(t.db());
  const s = scoped(t.db(), ws.id);
  const inbox = await s.inboxes.insert({
    name: "WhatsApp",
    channel: "whatsapp_qr",
    mode: "humano",
  });
  const contact = await s.contacts.upsertByExternalId(inbox.id, "+5511988887777", {});
  const conversation = await s.conversations.insert({
    inboxId: inbox.id,
    contactId: contact.id,
    state: "humano",
  });
  const message = await s.messages.insertOutbound({
    conversationId: conversation.id,
    inboxId: inbox.id,
    author: "human",
    kind: "text",
    text: "Já te respondo",
  });
  return { workspaceId: ws.id, s, message };
}

function fakeJob(data: { workspaceId: string; messageId: string }) {
  const delayed: { at: number; token: string }[] = [];
  return {
    job: {
      data,
      attemptsMade: 0,
      opts: { attempts: 3 },
      moveToDelayed: async (at: number, token?: string) => {
        delayed.push({ at, token: token ?? "" });
      },
    } as never,
    delayed,
  };
}

describe("job outbound: limite e falha final do canal", () => {
  it("limite cheio → aguardando_limite, job adiado até a vaga, sem gastar tentativa; depois sai", async () => {
    const { workspaceId, s, message } = await seed();
    const retryAt = new Date(Date.now() + 30 * 60_000);
    const { deps, events } = setup([
      async () => {
        throw new ChannelRateLimitedError(retryAt);
      },
      async () => {
        throw new ChannelRateLimitedError(retryAt);
      },
      async () => ({ externalId: "3EB0FEITO" }),
    ]);
    const first = fakeJob({ workspaceId, messageId: message.id });
    await expect(processOutbound(deps, first.job, "tok-1")).rejects.toBeInstanceOf(DelayedError);
    expect(first.delayed).toEqual([{ at: retryAt.getTime(), token: "tok-1" }]);
    const waiting = await s.messages.get(message.id);
    expect(waiting?.sendStatus).toBe("aguardando_limite");
    expect(waiting?.sendError).toBeNull();
    expect(
      events.map((e) => [e.type, (e.payload.message as { sendStatus: string }).sendStatus]),
    ).toEqual([["message.updated", "aguardando_limite"]]);

    // Ainda cheio: continua esperando (sem outro evento).
    const second = fakeJob({ workspaceId, messageId: message.id });
    await expect(processOutbound(deps, second.job, "tok-2")).rejects.toBeInstanceOf(DelayedError);
    expect(second.delayed).toHaveLength(1);
    expect(events).toHaveLength(1);

    // Abriu vaga: a mensagem que esperava sai.
    await processOutbound(deps, fakeJob({ workspaceId, messageId: message.id }).job, "tok-3");
    expect(await s.messages.get(message.id)).toMatchObject({
      sendStatus: "enviada",
      externalId: "3EB0FEITO",
    });
  });

  it("falha final do canal (serviço mudo) → erro na 1ª tentativa, sem repetir sozinho", async () => {
    const { workspaceId, s, message } = await seed();
    const { deps, events } = setup([
      async () => {
        throw new ChannelDeliveryFailedError("whatsapp: timeout");
      },
    ]);
    await expect(
      processOutbound(deps, fakeJob({ workspaceId, messageId: message.id }).job, "tok"),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(await s.messages.get(message.id)).toMatchObject({
      sendStatus: "erro",
      sendError: DELIVERY_FAILED,
    });
    expect(events.at(-1)?.type).toBe("message.updated");
  });
});

describe("job outbound no BullMQ de verdade (Valkey banco 13)", () => {
  it("limite cheio: o worker adia o job com o token e ele sai depois, sem gastar tentativa", async () => {
    const u = new URL(valkeyUrl());
    u.pathname = "/13";
    const url = u.toString();
    const prefix = `botbot-test-limit-${randomBytes(4).toString("hex")}`;
    const valkey = createValkey(url);
    const queues = createPipelineQueues(url, prefix);
    const { workspaceId, s, message } = await seed();
    const attempts: number[] = [];
    let calls = 0;
    const channel: Channel = {
      kind: "whatsapp_qr",
      deliver: async () => {
        calls += 1;
        if (calls === 1) throw new ChannelRateLimitedError(new Date(Date.now() + 300));
        return { externalId: "3EB0DEPOIS" };
      },
    };
    const deps = {
      db: t.db(),
      log: pino({ level: "silent" }),
      valkey,
      queues,
      eventsChannel: eventsChannel(prefix),
      channels: createChannelRegistry([channel]),
      lockPrefix: `${prefix}:lock`,
      timing: DEFAULT_TIMING,
      aborts: createTurnAborts(),
      now: () => new Date(),
    } as unknown as PipelineDeps;
    const pipeline = await startPipelineWorkers(deps, url, { prefix });
    try {
      await enqueueOutbound(queues.outbound, { workspaceId, messageId: message.id });
      const deadline = Date.now() + 10_000;
      let row = await s.messages.get(message.id);
      while (row?.sendStatus !== "enviada" && Date.now() < deadline) {
        if (row?.sendStatus === "aguardando_limite") attempts.push(1);
        await new Promise((r) => setTimeout(r, 50));
        row = await s.messages.get(message.id);
      }
      expect(row).toMatchObject({ sendStatus: "enviada", externalId: "3EB0DEPOIS" });
      expect(calls).toBe(2);
      // Passou por "aguardando limite" antes de sair.
      expect(attempts.length).toBeGreaterThan(0);
    } finally {
      await pipeline.close();
      await queues.outbound.obliterate({ force: true });
      await closePipelineQueues(queues);
      let cursor = "0";
      do {
        const [next, found] = await valkey.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
        if (found.length > 0) await valkey.del(...found);
        cursor = next;
      } while (cursor !== "0");
      await valkey.quit();
    }
  });
});
