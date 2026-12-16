import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentAttemptRequest,
  type AgentProvider,
  createGuardedFetch,
  type LookupAll,
} from "@botbot/agent";
import { type Channel, createChannelRegistry, ingestInbound } from "@botbot/channels";
import {
  type AttendantConfig,
  AttendantConfigSchema,
  encryptSecret,
  loadMasterKeys,
} from "@botbot/core";
import {
  agentRuns,
  DEFAULT_HANDOFF_MESSAGE,
  eq,
  type InboxSchedule,
  type MessageKind,
  type NewInbox,
  scoped,
} from "@botbot/db";
import { makeWorkspace, useTestDb } from "@botbot/db/testing";
import { createDiskStore } from "@botbot/files";
import {
  type BotbotEvent,
  closePipelineQueues,
  createPipelineQueues,
  createValkey,
  eventsChannel,
  type PipelineQueues,
  publishEvent,
  subscribeEvents,
} from "@botbot/queue";
import type { Redis } from "ioredis";
import { pino } from "pino";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AUDIO_NOTICE,
  closeConversation,
  DOCUMENT_ACK,
} from "../src/pipeline/conversation-turn.ts";
import type { PipelineDeps } from "../src/pipeline/deps.ts";
import { createTurnAborts } from "../src/pipeline/events.ts";
import { conversationLockKey } from "../src/pipeline/lock.ts";
import { processAutoReturn } from "../src/pipeline/timers-job.ts";
import { startPipelineWorkers } from "../src/pipeline/workers.ts";
import { valkeyUrl } from "./helpers.ts";

const t = useTestDb();
const prefix = `botbot-test-${randomBytes(4).toString("hex")}`;
const channel = eventsChannel(prefix);
const lockPrefix = `${prefix}:lock`;
const GROUPING_MS = 200;
const UNKNOWN = AttendantConfigSchema.parse({}).prompt.unknownAnswerMessage;

let valkey: Redis;
let queues: PipelineQueues;
let dir: string;
let pipeline: { close(): Promise<void> };
let events: { close(): Promise<void> };
let deps: PipelineDeps;

/** API de teste das ferramentas de conector (`/falha` responde 503). */
const TOOL_SECRET = "tok-worker-segredo-4471";
let toolServer: Server;
let toolPort = 0;
const toolHits: { method: string; url: string; auth: string | undefined }[] = [];
const toolLookup: LookupAll = async (host) => {
  if (host.endsWith(".exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error("ENOTFOUND");
};

const received: BotbotEvent[] = [];
/** Entregas do canal falso (`#falha-entrega` lança). */
const deliveries: { conversationId: string; text: string }[] = [];
let deliveryAttempts = 0;
/** Chamadas ao modelo falso. */
const calls: AgentAttemptRequest[] = [];
let onCall: ((req: AgentAttemptRequest) => Promise<void>) | null = null;
/** Ganchos de teste: rodam entre as regras de envio e a gravação do turno / antes do gate da saída. */
let beforeCommit: ((conversationId: string) => Promise<void>) | null = null;
let beforeOutboundGate: ((messageId: string) => Promise<void>) | null = null;

const NEW_HEADER = "# Mensagens novas do contato (responda a elas)\n";
const newBlock = (transcript: string) =>
  transcript
    .slice(transcript.lastIndexOf(NEW_HEADER) + NEW_HEADER.length)
    .split("\n")
    .map((l) => l.replace(/^\[contato\]\s*/, ""))
    .join("\n")
    .trim();

/** Modelo falso: `#lento` espera o cancelamento, `#naosei` responde a mensagem "não sei". */
function testProvider(): AgentProvider {
  return {
    type: "agent",
    listModels: async () => [],
    testConnection: async () => ({ ok: true }),
    runAttempt: async (req) => {
      calls.push(req);
      await onCall?.(req);
      const text = newBlock(req.transcript);
      if (text.includes("#lento")) {
        await new Promise<void>((_, reject) => {
          const fail = () => reject(req.signal.reason ?? new Error("cancelado"));
          if (req.signal.aborted) fail();
          req.signal.addEventListener("abort", fail, { once: true });
        });
      }
      const call = /#ferramenta:([A-Za-z0-9_-]+)(?:\s+(\{.*?\}))?/s.exec(text);
      if (call?.[1]) {
        const input = call[2] ? JSON.parse(call[2]) : {};
        await req.tools.find((x) => x.name === call[1])?.execute(input);
      }
      const reply = text.includes("#naosei")
        ? UNKNOWN
        : text.includes("#NAOSEI")
          ? `  ${UNKNOWN.toUpperCase()}  `
          : `eco: ${text}`;
      return { text: reply, hitStepLimit: false, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
}

const fakeChannel: Channel = {
  kind: "widget",
  deliver: async ({ conversation, message }) => {
    deliveryAttempts++;
    if (message.text.includes("#falha-entrega")) throw new Error("canal fora do ar");
    deliveries.push({ conversationId: conversation.id, text: message.text });
    return { externalId: null };
  },
};

beforeAll(async () => {
  toolServer = createServer((req, res) => {
    toolHits.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers.authorization,
    });
    // `/lenta` responde depois do tempo limite da ferramenta (1 s): a chamada fica incerta.
    if (req.url?.startsWith("/lenta")) {
      setTimeout(() => {
        if (res.destroyed) return;
        res.writeHead(201, { "content-type": "application/json" });
        res.end("{}");
      }, 1_500);
      return;
    }
    const failing = req.url?.startsWith("/falha");
    res.writeHead(failing ? 503 : 201, { "content-type": "application/json" });
    res.end(JSON.stringify(failing ? { erro: "fora" } : { criado: true, n: toolHits.length }));
  });
  await new Promise<void>((r) => toolServer.listen(0, "127.0.0.1", r));
  toolPort = (toolServer.address() as AddressInfo).port;
  const url = valkeyUrl();
  valkey = createValkey(url);
  queues = createPipelineQueues(url, prefix);
  dir = await mkdtemp(join(tmpdir(), "botbot-pipeline-"));
  deps = {
    db: t.db(),
    files: createDiskStore(dir),
    keys: loadMasterKeys({ BOTBOT_MASTER_KEY: randomBytes(32).toString("base64") }),
    log: pino({ level: "silent" }),
    nodeEnv: "test",
    ollamaUrl: "http://127.0.0.1:1/v1",
    embeddingsFake: true,
    valkey,
    queues,
    channels: createChannelRegistry([fakeChannel]),
    createProvider: () => testProvider(),
    providerOptions: { nodeEnv: "test", dataDir: dir },
    eventsChannel: channel,
    lockPrefix,
    timing: {
      groupingWindowMs: GROUPING_MS,
      lockTtlMs: 2000,
      lockRenewMs: 500,
      lockRetryMs: 100,
      outboundBackoffMs: 50,
      turnSleep: async () => {},
    },
    aborts: createTurnAborts(),
    now: () => new Date(),
    hooks: {
      beforeCommit: async (id) => beforeCommit?.(id),
      beforeOutboundGate: async (id) => beforeOutboundGate?.(id),
    },
    connectorFetch: createGuardedFetch({
      allowPrivate: false,
      lookup: toolLookup,
      testOnlyAllowAddresses: ["127.0.0.1"],
    }),
  };
  pipeline = await startPipelineWorkers(deps, url, { prefix, turnConcurrency: 4 });
  events = await subscribeEvents(valkey, (e) => void received.push(e), channel);
});

afterAll(async () => {
  await pipeline?.close();
  await events?.close();
  if (queues) {
    await Promise.all(
      [queues.inbound, queues.outbound, queues.timers].map((q) => q.obliterate({ force: true })),
    );
    await closePipelineQueues(queues);
  }
  if (valkey) {
    let cursor = "0";
    do {
      const [next, keys] = await valkey.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
      cursor = next;
      if (keys.length) await valkey.del(...keys);
    } while (cursor !== "0");
    await valkey.quit();
  }
  if (dir) await rm(dir, { recursive: true, force: true });
  if (toolServer) {
    toolServer.closeAllConnections();
    await new Promise((r) => toolServer.close(r));
  }
});

beforeEach(() => {
  deliveries.length = 0;
  calls.length = 0;
  deliveryAttempts = 0;
  onCall = null;
  beforeCommit = null;
  beforeOutboundGate = null;
  toolHits.length = 0;
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Maybe<T> = T | null | undefined | false;
async function waitFor<T>(
  fn: () => Promise<Maybe<T>> | Maybe<T>,
  label: string,
  timeoutMs = 8000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`tempo esgotado esperando: ${label}`);
    await sleep(25);
  }
}

/** Faixa só num dia diferente de hoje (em São Paulo): agora está fora do horário. */
function otherDaySchedule(): InboxSchedule {
  const today = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
  }).format(new Date());
  const idx = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(today);
  const other = ((idx + 3) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6;
  return { days: { [other]: [{ start: "08:00", end: "18:00" }] } };
}
const ALWAYS_OPEN: InboxSchedule = {
  days: Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((d) => [d, [{ start: "00:00", end: "24:00" }]]),
  ),
};

async function setup(
  opts: {
    config?: (c: AttendantConfig) => void;
    inbox?: Partial<NewInbox>;
    noAttendant?: boolean;
    /** Cria o conector "Loja" neste workspace e liga as ferramentas ao atendente. */
    connectors?: boolean;
  } = {},
) {
  const db = t.db();
  const ws = await makeWorkspace(db);
  const s = scoped(db, ws.id);
  const provider = await s.providers.insert({ kind: "fake", name: "Falso" });
  const config = AttendantConfigSchema.parse({ model: { providerId: provider.id, model: "eco" } });
  if (opts.connectors) config.tools.connectorToolIds = await lojaConnector(s);
  opts.config?.(config);
  const attendant = await s.attendants.insert({ name: "Bia" });
  const version = await s.attendantVersions.insert({
    attendantId: attendant.id,
    number: 1,
    config,
    createdBy: "teste",
  });
  await s.attendants.update(attendant.id, { currentVersionId: version.id });
  const inbox = await s.inboxes.insert({
    name: "Site",
    channel: "widget",
    mode: "bot",
    attendantId: opts.noAttendant ? null : attendant.id,
    ...opts.inbox,
  });
  const contactId = `visitante-${randomUUID()}`;
  const send = (text: string, o: { externalId?: string; kind?: MessageKind } = {}) =>
    ingestInbound(deps, {
      workspaceId: ws.id,
      inboxId: inbox.id,
      externalId: o.externalId ?? randomUUID(),
      contact: { externalId: contactId, name: "Maria Souza" },
      kind: o.kind ?? "text",
      text,
      receivedAt: new Date(),
    });
  const outbound = async (conversationId: string) =>
    (await s.messages.listFor(conversationId, { limit: 200 })).filter((m) => m.direction === "out");
  const runs = (conversationId: string) =>
    db.select().from(agentRuns).where(eq(agentRuns.conversationId, conversationId));
  return { db, ws, s, inbox, attendant, config, send, outbound, runs };
}

describe("pipeline de mensagens", () => {
  it("duas mensagens a 100 ms viram um turno só com as duas", async () => {
    const { send, outbound } = await setup();
    const a = await send("oi");
    await sleep(100);
    const b = await send("tudo bem?");
    expect(b.conversationId).toBe(a.conversationId);
    await waitFor(() => deliveries.length === 1, "resposta");
    await sleep(GROUPING_MS * 2);
    expect(calls).toHaveLength(1);
    const block = newBlock(calls[0]?.transcript ?? "");
    expect(block).toContain("oi");
    expect(block).toContain("tudo bem?");
    const out = await outbound(a.conversationId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ author: "bot", sendStatus: "enviada" });
    expect(out[0]?.agentRunId).not.toBeNull();
    expect(received.some((e) => e.type === "message.created")).toBe(true);
    expect(
      received.some(
        (e) =>
          e.type === "message.updated" && (e.payload.message as { id: string }).id === out[0]?.id,
      ),
    ).toBe(true);
  });

  it("mensagem duplicada não gera turno", async () => {
    const { send, s } = await setup();
    const first = await send("olá", { externalId: "m-1" });
    await waitFor(() => deliveries.length === 1, "resposta");
    const again = await send("olá", { externalId: "m-1" });
    expect(again).toEqual({
      duplicate: true,
      conversationId: first.conversationId,
      messageId: first.messageId,
    });
    await sleep(GROUPING_MS * 3);
    expect(calls).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
    const inbound = (await s.messages.listFor(first.conversationId, { limit: 50 })).filter(
      (m) => m.direction === "in",
    );
    expect(inbound).toHaveLength(1);
  });

  it("pedido explícito por uma pessoa passa para humano sem chamar o modelo", async () => {
    const { send, s } = await setup({});
    const r = await send("Oi, posso falar com uma pessoa?");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "humano",
    );
    await waitFor(() => deliveries.length === 1, "mensagem de passagem");
    expect(deliveries[0]?.text).toBe(DEFAULT_HANDOFF_MESSAGE);
    expect(calls).toHaveLength(0);
    expect((await s.conversations.get(r.conversationId))?.handoffReason).toBe("pedido_do_contato");
  });

  it("com o pedido explícito desligado, o modelo responde", async () => {
    const { send, s } = await setup({
      config: (c) => {
        c.safety.handoff.onExplicitRequest = false;
      },
    });
    const r = await send("posso falar com uma pessoa?");
    await waitFor(() => deliveries.length === 1, "resposta do bot");
    expect(calls).toHaveLength(1);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("bot");
  });

  it("palavra-chave passa para humano sem chamar o modelo", async () => {
    const { send, s, outbound } = await setup({
      config: (c) => {
        c.safety.handoff.keywords = ["humano"];
      },
    });
    const r = await send("Quero falar com um HUMANO agora");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "humano",
    );
    await waitFor(() => deliveries.length === 1, "mensagem de passagem");
    expect(deliveries[0]?.text).toBe(DEFAULT_HANDOFF_MESSAGE);
    expect(calls).toHaveLength(0);
    const out = await outbound(r.conversationId);
    expect(out.map((m) => m.author)).toEqual(["system"]);
    expect((await s.conversations.get(r.conversationId))?.handoffReason).toBe("palavra_chave");
    expect(
      received.some(
        (e) => e.type === "conversation.handoff" && e.payload.conversationId === r.conversationId,
      ),
    ).toBe(true);
  });

  it("pessoa assume durante um turno #lento: nada do bot é gravado nem enviado", async () => {
    const { send, s, ws, outbound, runs } = await setup();
    const r = await send("#lento pensa bastante");
    await waitFor(() => calls.length === 1, "modelo chamado");
    await s.conversations.setState(r.conversationId, "humano");
    await publishEvent(
      valkey,
      {
        type: "conversation.state",
        workspaceId: ws.id,
        payload: { conversationId: r.conversationId, state: "humano" },
      },
      channel,
    );
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução registrada");
    expect(run?.skippedReason).toBe("conversa_com_humano");
    await sleep(GROUPING_MS * 2);
    expect(await outbound(r.conversationId)).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
  });

  it("estado muda no banco sem evento: o turno relê e não grava a resposta", async () => {
    const { send, s, outbound, runs } = await setup();
    let convId = "";
    onCall = async () => {
      await s.conversations.setState(convId, "humano");
    };
    const r = await send("me responde");
    convId = r.conversationId;
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução registrada");
    expect(run?.skippedReason).toBe("conversa_com_humano");
    expect(await outbound(r.conversationId)).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
  });

  it("trava presa de um worker morto expira e a conversa é processada uma vez", async () => {
    const { send, runs, outbound } = await setup();
    const r = await send("oi depois da trava");
    // Worker morto: a trava fica com outro dono até expirar (700 ms).
    await valkey.set(conversationLockKey(lockPrefix, r.conversationId), "worker-morto", "PX", 700);
    const started = Date.now();
    await waitFor(() => deliveries.length === 1, "resposta depois da trava", 10_000);
    expect(Date.now() - started).toBeGreaterThanOrEqual(600);
    await sleep(500);
    expect(calls).toHaveLength(1);
    expect(await runs(r.conversationId)).toHaveLength(1);
    expect(await outbound(r.conversationId)).toHaveLength(1);
  });

  it("limite por hora atingido: skipped_reason limite_por_hora e nada enviado", async () => {
    const { send, runs, outbound } = await setup({
      config: (c) => {
        c.safety.maxMessagesPerContactPerHour = 2;
      },
    });
    const r = await send("um");
    await waitFor(() => deliveries.length === 1, "primeira");
    await send("dois");
    await waitFor(() => deliveries.length === 2, "segunda");
    await send("três");
    await waitFor(
      async () => (await runs(r.conversationId)).some((x) => x.skippedReason === "limite_por_hora"),
      "limite",
    );
    await sleep(GROUPING_MS);
    expect(deliveries).toHaveLength(2);
    expect(calls).toHaveLength(2);
    expect(await outbound(r.conversationId)).toHaveLength(2);
  });

  it("bot_fora_do_horario: dentro do horário não responde; fora responde", async () => {
    const { send, s, inbox, runs } = await setup({
      inbox: { mode: "bot_fora_do_horario", schedule: ALWAYS_OPEN, outOfHoursMessage: "Fechado" },
    });
    const r = await send("alguém aí?");
    await waitFor(
      async () =>
        (await runs(r.conversationId)).some((x) => x.skippedReason === "dentro_do_horario_humano"),
      "pulado dentro do horário",
    );
    await sleep(GROUPING_MS);
    expect(deliveries).toHaveLength(0);
    expect(calls).toHaveLength(0);

    await s.inboxes.update(inbox.id, { schedule: otherDaySchedule() });
    await send("e agora?");
    await waitFor(() => deliveries.length === 1, "resposta fora do horário");
    expect(deliveries[0]?.text).toContain("e agora?");
  });

  it("duas respostas 'não sei' seguidas com limite 2 passam para humano", async () => {
    const { send, s } = await setup({
      config: (c) => {
        c.safety.handoff.afterUnknownAnswers = 2;
      },
    });
    const r = await send("#naosei primeira");
    await waitFor(() => deliveries.length === 1, "primeiro não sei");
    expect(deliveries[0]?.text).toBe(UNKNOWN);
    expect((await s.conversations.get(r.conversationId))?.unknownStreak).toBe(1);
    await send("#naosei segunda");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "humano",
    );
    await waitFor(() => deliveries.length === 2, "mensagem de passagem");
    expect(deliveries[1]?.text).toBe(DEFAULT_HANDOFF_MESSAGE);
    const conv = await s.conversations.get(r.conversationId);
    expect(conv?.handoffReason).toBe("respostas_sem_saber");
    expect(conv?.unknownStreak).toBe(0);
  });

  it("ferramenta passar_para_humano: responde e passa para humano", async () => {
    const { send, s } = await setup();
    const r = await send("#ferramenta:passar_para_humano meu pedido veio errado");
    await waitFor(() => deliveries.length === 2, "resposta e passagem");
    expect(deliveries[1]?.text).toBe(DEFAULT_HANDOFF_MESSAGE);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("humano");
  });

  it("turno com ferramenta grava os passos saneados no agent_runs", async () => {
    const { send, runs } = await setup();
    const r = await send(
      '#ferramenta:passar_para_humano {"motivo":"pediu","authorization":"Bearer segredo-do-passo-1","apiKey":"segredo-do-passo-2"} agora',
    );
    await waitFor(() => deliveries.length === 2, "resposta e passagem");
    const [run] = await runs(r.conversationId);
    expect(run?.steps).toHaveLength(1);
    expect(run?.steps?.[0]).toMatchObject({
      type: "tool_call",
      name: "passar_para_humano",
      error: null,
      ms: expect.any(Number),
    });
    expect(run?.steps?.[0]?.input).toContain("pediu");
    expect(JSON.stringify(run?.steps)).not.toContain("segredo-do-passo");
  });

  it("turno sem ferramenta grava lista vazia de passos", async () => {
    const { send, runs } = await setup();
    const r = await send("oi");
    await waitFor(() => deliveries.length === 1, "resposta");
    const rows = await waitFor(async () => {
      const got = await runs(r.conversationId);
      return got.length > 0 ? got : null;
    }, "execução");
    expect(rows[0]?.steps).toEqual([]);
  });

  it("falha na entrega: mensagem fica erro depois de 3 tentativas", async () => {
    const { send, outbound } = await setup();
    const r = await send("#falha-entrega");
    const msg = await waitFor(async () => {
      const out = await outbound(r.conversationId);
      return out[0]?.sendStatus === "erro" ? out[0] : null;
    }, "erro na entrega");
    expect(deliveryAttempts).toBe(3);
    expect(msg.sendError).toBeTruthy();
    expect(deliveries).toHaveLength(0);
  });

  it("boas-vindas só na primeira mensagem", async () => {
    const { send, outbound } = await setup({
      config: (c) => {
        c.prompt.welcomeMessage = "Oi! Eu sou a Bia.";
      },
    });
    const r = await send("primeira");
    await waitFor(() => deliveries.length === 2, "boas-vindas e resposta");
    expect(deliveries.map((d) => d.text)).toEqual(["Oi! Eu sou a Bia.", "eco: primeira"]);
    await send("segunda");
    await waitFor(() => deliveries.length === 3, "segunda resposta");
    expect(deliveries[2]?.text).toBe("eco: segunda");
    const out = await outbound(r.conversationId);
    expect(out.filter((m) => m.text === "Oi! Eu sou a Bia.")).toHaveLength(1);
    expect(out[0]?.author).toBe("bot");
  });

  it("conversa encerrada + nova mensagem: conversa nova com o resumo da anterior", async () => {
    const { send, s } = await setup();
    const first = await send("quero uma pizza de calabresa");
    await waitFor(() => deliveries.length === 1, "primeira resposta");
    await s.conversations.setState(first.conversationId, "encerrada");
    const second = await send("voltei");
    expect(second.conversationId).not.toBe(first.conversationId);
    await waitFor(() => deliveries.length === 2, "resposta na conversa nova");
    const last = calls.at(-1);
    expect(last?.instructions).toContain("pizza de calabresa");
    expect(last?.transcript).not.toContain("pizza de calabresa");
  });

  it("aviso de fora do horário: modo humano, uma vez a cada 12 h, autor sistema", async () => {
    const { send, s, outbound } = await setup({
      noAttendant: true,
      inbox: {
        mode: "humano",
        schedule: otherDaySchedule(),
        outOfHoursMessage: "Estamos fora do horário.",
      },
    });
    const r = await send("oi");
    expect((await s.conversations.get(r.conversationId))?.state).toBe("humano");
    await waitFor(() => deliveries.length === 1, "aviso");
    expect(deliveries[0]?.text).toBe("Estamos fora do horário.");
    await send("oi de novo");
    await sleep(GROUPING_MS * 2);
    expect(deliveries).toHaveLength(1);
    await s.conversations.update(r.conversationId, {
      outOfHoursSentAt: new Date(Date.now() - 13 * 3600_000),
    });
    await send("ainda aí?");
    await waitFor(() => deliveries.length === 2, "aviso de novo depois de 12 h");
    const out = await outbound(r.conversationId);
    expect(out.map((m) => m.author)).toEqual(["system", "system"]);
    expect(calls).toHaveLength(0);
  });

  it("aviso de fora do horário não vai no modo bot", async () => {
    const { send } = await setup({
      inbox: { mode: "bot", schedule: otherDaySchedule(), outOfHoursMessage: "Fechado" },
    });
    await send("oi");
    await waitFor(() => deliveries.length === 1, "resposta do bot");
    await sleep(GROUPING_MS);
    expect(deliveries.map((d) => d.text)).toEqual(["eco: oi"]);
  });

  it("documento: 'acknowledge' responde 'Recebi o arquivo.'; 'ignore' fica quieto", async () => {
    const ack = await setup({
      config: (c) => {
        c.multimodal.documents = "acknowledge";
      },
    });
    await ack.send("contrato.pdf", { kind: "document" });
    await waitFor(() => deliveries.length === 1, "confirmação");
    expect(deliveries[0]?.text).toBe(DOCUMENT_ACK);
    expect(calls).toHaveLength(0);

    deliveries.length = 0;
    const ignore = await setup();
    const r = await ignore.send("contrato.pdf", { kind: "document" });
    await sleep(GROUPING_MS * 3);
    expect(deliveries).toHaveLength(0);
    expect(calls).toHaveLength(0);
    expect(await ignore.outbound(r.conversationId)).toHaveLength(0);
  });

  it("áudio: avisa que ainda não ouve áudios, sem chamar o modelo", async () => {
    const { send } = await setup();
    await send("", { kind: "audio" });
    await waitFor(() => deliveries.length === 1, "aviso de áudio");
    expect(deliveries[0]?.text).toBe(AUDIO_NOTICE);
    expect(calls).toHaveLength(0);
  });

  it("volta automática ao bot depois de auto_return_hours sem resposta humana", async () => {
    const { send, s, ws } = await setup({
      inbox: { autoReturnHours: 1 },
      config: (c) => {
        c.safety.handoff.keywords = ["humano"];
      },
    });
    const r = await send("humano por favor");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "humano",
    );
    const job = {
      workspaceId: ws.id,
      conversationId: r.conversationId,
      since: new Date().toISOString(),
    };
    await processAutoReturn({ ...deps, now: () => new Date(Date.now() + 30 * 60_000) }, job);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("humano");
    await processAutoReturn({ ...deps, now: () => new Date(Date.now() + 61 * 60_000) }, job);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("bot");
  });
  it("pessoa assume entre as regras e a passagem: nada do bot é gravado nem entregue", async () => {
    const { send, s, outbound, runs } = await setup();
    beforeCommit = async (id) => {
      await s.conversations.setState(id, "humano");
    };
    const r = await send("#ferramenta:passar_para_humano meu pedido veio errado");
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução registrada");
    expect(run?.skippedReason).toBe("conversa_com_humano");
    await sleep(GROUPING_MS * 2);
    expect(await outbound(r.conversationId)).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
    expect((await s.conversations.get(r.conversationId))?.handoffReason).toBeNull();
  });

  it("bot encerra: entrega a resposta final e a despedida, conversa fica encerrada", async () => {
    const { send, s, outbound } = await setup({
      config: (c) => {
        c.tools.builtin.closeConversation = true;
        c.safety.farewellMessage = "Até logo!";
      },
    });
    const r = await send("#ferramenta:encerrar_conversa tchau");
    await waitFor(() => deliveries.length === 2, "resposta e despedida");
    expect(deliveries[0]?.text).toContain("tchau");
    expect(deliveries[1]?.text).toBe("Até logo!");
    // A entrega fake é registrada antes de o status ser gravado: espera o status.
    const out = await waitFor(async () => {
      const rows = await outbound(r.conversationId);
      return rows.every((m) => m.sendStatus === "enviada") ? rows : null;
    }, "status enviada");
    expect(out.map((m) => [m.author, m.sendStatus])).toEqual([
      ["bot", "enviada"],
      ["system", "enviada"],
    ]);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("encerrada");
  });

  it("bot encerra com despedida igual à resposta: não repete", async () => {
    const { send, s } = await setup({
      config: (c) => {
        c.tools.builtin.closeConversation = true;
        c.safety.farewellMessage = "ECO: #ferramenta:encerrar_conversa tchau";
      },
    });
    const r = await send("#ferramenta:encerrar_conversa tchau");
    await waitFor(() => deliveries.length === 1, "resposta final");
    await sleep(GROUPING_MS * 2);
    expect(deliveries).toHaveLength(1);
    expect((await s.conversations.get(r.conversationId))?.state).toBe("encerrada");
  });

  it("closeConversation (botão da Task 6): encerra uma vez e envia a despedida", async () => {
    const { send, s, ws, outbound } = await setup({
      config: (c) => {
        c.safety.farewellMessage = "Obrigado pelo contato!";
      },
    });
    const r = await send("oi");
    await waitFor(() => deliveries.length === 1, "resposta");
    await s.conversations.setState(r.conversationId, "humano");
    const closed = await closeConversation(deps, ws.id, r.conversationId, "human");
    expect(closed?.state).toBe("encerrada");
    expect(await closeConversation(deps, ws.id, r.conversationId, "human")).toBeNull();
    await waitFor(() => deliveries.length === 2, "despedida");
    expect(deliveries[1]?.text).toBe("Obrigado pelo contato!");
    await sleep(GROUPING_MS);
    const out = await outbound(r.conversationId);
    expect(out.filter((m) => m.author === "system")).toHaveLength(1);
  });

  it("pessoa assume depois de enfileirar: mensagem fica cancelada e a execução guarda o motivo", async () => {
    const { send, s, outbound, runs } = await setup();
    beforeOutboundGate = async (messageId) => {
      const m = await s.messages.get(messageId);
      if (m) await s.conversations.setState(m.conversationId, "humano");
    };
    const r = await send("me responde");
    const msg = await waitFor(async () => {
      const out = await outbound(r.conversationId);
      return out[0]?.sendStatus === "cancelada" ? out[0] : null;
    }, "mensagem cancelada");
    expect(msg.sendError).toBe("conversa_com_humano");
    const [run] = await runs(r.conversationId);
    expect(run?.skippedReason).toBe("conversa_com_humano");
    expect(deliveries).toHaveLength(0);
    await waitFor(
      () =>
        received.some(
          (e) =>
            e.type === "message.updated" &&
            (e.payload as { message?: { id?: string; sendStatus?: string } }).message?.id ===
              msg.id &&
            (e.payload as { message?: { sendStatus?: string } }).message?.sendStatus ===
              "cancelada",
        ),
      "evento message.updated",
    );
    await sleep(GROUPING_MS * 2);
    expect(deliveryAttempts).toBe(0);
  });

  it("'não sei' com maiúsculas e espaços conta como 'não sei' e não é repetido na passagem", async () => {
    const { send, s } = await setup({
      config: (c) => {
        c.safety.handoff.afterUnknownAnswers = 1;
      },
    });
    const r = await send("#NAOSEI");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "humano",
    );
    await waitFor(() => deliveries.length >= 1, "passagem");
    await sleep(GROUPING_MS * 2);
    expect(deliveries.map((d) => d.text)).toEqual([DEFAULT_HANDOFF_MESSAGE]);
  });

  it("WORKER_TURN_CONCURRENCY=4: 10 turnos ao mesmo tempo, no máximo 4 rodando juntos", async () => {
    const convs = await Promise.all(Array.from({ length: 10 }, () => setup()));
    let active = 0;
    let peak = 0;
    let finished = 0;
    onCall = async () => {
      active++;
      peak = Math.max(peak, active);
      await sleep(300);
      active--;
      finished++;
    };
    await Promise.all(convs.map((c) => c.send("oi, tudo bem?")));
    await waitFor(() => finished >= 10, "10 turnos", 20_000);
    expect(calls).toHaveLength(10);
    expect(peak).toBeLessThanOrEqual(4);
    // E de fato roda em paralelo (não um por vez).
    expect(peak).toBe(4);
    // As respostas saem pela fila de saída depois do turno: espere todas para não vazarem
    // para o próximo teste (que conta as entregas).
    await waitFor(() => deliveries.length >= 10, "10 entregas", 20_000);
  });
});

/**
 * Conector HTTP "Loja" com `criar` (POST com segredo), `quebrada` (503) e `lenta` (POST com
 * segredo que estoura o tempo limite de 1 s).
 */
async function lojaConnector(s: ReturnType<typeof scoped>) {
  const c = await s.connectors.insert({
    kind: "http",
    name: "Loja",
    allowedHosts: ["api.exemplo.test"],
    secrets: {
      token: { encrypted: encryptSecret(TOOL_SECRET, deps.keys), preview: "••••4471" },
    },
  });
  const schema = { type: "object", properties: { pedido: { type: "string" } } };
  const tools = await s.connectorTools.replaceForConnector(c.id, [
    {
      name: "criar",
      inputSchema: schema,
      method: "POST",
      urlTemplate: `http://api.exemplo.test:${toolPort}/pedidos`,
      headers: [{ name: "Authorization", value: null, secretRef: "token" }],
      bodyTemplate: { pedido: "{{pedido}}" },
    },
    {
      name: "quebrada",
      inputSchema: schema,
      method: "GET",
      urlTemplate: `http://api.exemplo.test:${toolPort}/falha/{{pedido}}`,
    },
    {
      name: "lenta",
      inputSchema: schema,
      method: "POST",
      urlTemplate: `http://api.exemplo.test:${toolPort}/lenta`,
      headers: [{ name: "Authorization", value: null, secretRef: "token" }],
      bodyTemplate: { pedido: "{{pedido}}" },
      timeoutMs: 1_000,
    },
  ]);
  return (tools ?? []).map((x) => x.id);
}

/** Turno completo (janela + modelo + API de teste): folga para a máquina carregada. */
const TURN_TEST_TIMEOUT_MS = 15_000;

describe("ferramentas de conector no turno do worker", { timeout: TURN_TEST_TIMEOUT_MS }, () => {
  it("POST do conector: chama a API com o segredo; passo gravado sem ele", async () => {
    const { send, runs } = await setup({ connectors: true });
    const r = await send('#ferramenta:loja__criar {"pedido":"7"}');
    await waitFor(() => deliveries.length === 1, "resposta");
    expect(toolHits).toEqual([{ method: "POST", url: "/pedidos", auth: TOOL_SECRET }]);
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução");
    expect(run?.steps?.[0]).toMatchObject({ name: "loja__criar", error: null });
    expect(run?.steps?.[0]?.input).toContain("7");
    expect(JSON.stringify(run)).not.toContain(TOOL_SECRET);
    expect(JSON.stringify(calls.map((c) => c.transcript))).not.toContain(TOOL_SECRET);
  });

  it("ferramenta de conector de outro workspace não é oferecida", async () => {
    const db = t.db();
    const foreign = await lojaConnector(scoped(db, (await makeWorkspace(db)).id));
    const { send, runs } = await setup({
      config: (c) => {
        c.tools.connectorToolIds = foreign;
      },
    });
    const r = await send('#ferramenta:loja__criar {"pedido":"1"}');
    await waitFor(() => deliveries.length === 1, "resposta");
    expect(toolHits).toHaveLength(0);
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução");
    expect(run?.steps).toEqual([]);
  });

  it("onToolFailure: ferramenta de conector que falha passa para humano", async () => {
    const { send, s, runs } = await setup({
      connectors: true,
      config: (c) => {
        c.safety.handoff.onToolFailure = true;
      },
    });
    const r = await send('#ferramenta:loja__quebrada {"pedido":"9"}');
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "passagem",
    );
    const conv = await s.conversations.get(r.conversationId);
    expect(conv?.handoffReason).toBe("falha_de_ferramenta");
    expect(toolHits).toEqual([{ method: "GET", url: "/falha/9", auth: undefined }]);
    // A passagem é gravada antes do registro da execução: espere a linha.
    const [run] = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.length > 0 ? rows : null;
    }, "execução");
    expect(run?.steps?.[0]?.error).toContain("falha_http");
    // Resposta e aviso de passagem entregues (nada sobra para o próximo teste).
    await waitFor(() => deliveries.length === 2, "resposta e passagem");
    expect(deliveries[1]?.text).toBe(DEFAULT_HANDOFF_MESSAGE);
  });

  it("nova tentativa do turno (job falhou depois do POST) não repete o POST", async () => {
    const { send, runs, outbound } = await setup({ connectors: true });
    let failOnce = true;
    beforeCommit = async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("worker caiu antes de gravar");
      }
    };
    const r = await send('#ferramenta:loja__criar {"pedido":"5"}');
    await waitFor(() => calls.length === 1 && !failOnce, "primeira tentativa");
    await sleep(GROUPING_MS * 2);
    const mine = () => deliveries.filter((d) => d.conversationId === r.conversationId);
    expect(mine()).toHaveLength(0);
    expect(toolHits).toHaveLength(1);
    // Nova mensagem no mesmo bloco: o turno roda de novo, com a mesma primeira mensagem.
    await send("e aí?");
    await waitFor(() => mine().length === 1, "resposta da nova tentativa");
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(toolHits).toHaveLength(1);
    const all = await runs(r.conversationId);
    const last = all.find((x) => x.status === "ok" && (x.steps?.length ?? 0) > 0);
    expect(last?.steps?.[0]).toMatchObject({ name: "loja__criar", reused: true, error: null });
    expect(await outbound(r.conversationId)).toHaveLength(1);
  });

  it("POST incerto (tempo esgotado): a nova tentativa não repete, devolve chamada_incerta e passa para humano", async () => {
    const { send, s, runs } = await setup({
      connectors: true,
      config: (c) => {
        c.safety.handoff.onToolFailure = true;
      },
    });
    let failOnce = true;
    beforeCommit = async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("worker caiu antes de gravar");
      }
    };
    const lenta = () => toolHits.filter((h) => h.url === "/lenta");
    const r = await send('#ferramenta:loja__lenta {"pedido":"3"}');
    await waitFor(() => calls.length === 1 && !failOnce, "primeira tentativa");
    expect(lenta()).toHaveLength(1);
    // Marcador no Valkey, sem segredo.
    const cacheKey = await waitFor(async () => {
      const keys = await valkey.keys(`${lockPrefix}:toolcache:${r.conversationId}:*`);
      return keys[0] ?? null;
    }, "marcador");
    const marker = await valkey.hgetall(cacheKey);
    expect(Object.values(marker)).toEqual([JSON.stringify({ inFlight: true })]);
    expect(await valkey.ttl(cacheKey)).toBeGreaterThan(0);
    await send("e aí?");
    await waitFor(
      async () => (await s.conversations.get(r.conversationId))?.state === "humano",
      "passagem",
    );
    expect((await s.conversations.get(r.conversationId))?.handoffReason).toBe(
      "falha_de_ferramenta",
    );
    expect(lenta()).toHaveLength(1);
    const run = await waitFor(async () => {
      const rows = await runs(r.conversationId);
      return rows.find((x) => (x.steps?.length ?? 0) > 0) ?? null;
    }, "execução");
    expect(run.steps?.[0]).toMatchObject({
      name: "loja__lenta",
      error: "chamada_incerta: a chamada anterior pode ter sido concluída",
    });
    expect(run.steps?.[0]?.output).toContain("chamada_incerta");
    expect(JSON.stringify(run)).not.toContain(TOOL_SECRET);
    expect(JSON.stringify(await valkey.hgetall(cacheKey))).not.toContain(TOOL_SECRET);
    const mine = () => deliveries.filter((d) => d.conversationId === r.conversationId);
    await waitFor(() => mine().length === 2, "resposta e passagem");
  });
});
