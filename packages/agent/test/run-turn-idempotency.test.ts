import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { type AttendantConfig, defaultAttendantConfig } from "@botbot/core";
import { MockLanguageModelV4 } from "ai/test";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AgentAttemptRequest,
  type AgentProvider,
  type BotTool,
  buildHttpTool,
  type ChatMessage,
  createGuardedFetch,
  type LookupAll,
  type ModelProvider,
  memoryToolCache,
  runTurn,
  sanitizeSteps,
  type ToolResultCache,
  type TurnInput,
  toolCacheKey,
  UNCERTAIN_CALL_RESULT,
} from "../src/index.ts";

type CallOptions = Parameters<MockLanguageModelV4["doGenerate"]>[0];
type GenerateResult = Awaited<ReturnType<MockLanguageModelV4["doGenerate"]>>;

const usage: GenerateResult["usage"] = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};
const text = (t: string): GenerateResult => ({
  content: [{ type: "text", text: t }],
  finishReason: { unified: "stop", raw: undefined },
  usage,
  warnings: [],
});
const toolCall = (toolName: string, input: unknown, id: string): GenerateResult => ({
  content: [{ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }],
  finishReason: { unified: "tool-calls", raw: undefined },
  usage,
  warnings: [],
});

/** Espera o cancelamento da tentativa (o modelo "trava" e estoura o tempo). */
const hang = (signal: AbortSignal | undefined) =>
  new Promise<never>((_, reject) => {
    const fail = () => reject(signal?.reason ?? new Error("cancelado"));
    if (signal?.aborted) fail();
    signal?.addEventListener("abort", fail, { once: true });
  });

/**
 * Modelo que pede `toolName(args)` e, na 1ª tentativa, trava depois do resultado da ferramenta
 * (timeout da tentativa); na 2ª, responde normalmente.
 */
function timeoutAfterTool(toolName: string, args: unknown) {
  let attempt = 0;
  const provider: ModelProvider = {
    type: "ai-sdk",
    listModels: async () => [],
    testConnection: async () => ({ ok: true }),
    languageModel: (modelId) =>
      new MockLanguageModelV4({
        provider: "scripted",
        modelId,
        doGenerate: async (options: CallOptions) => {
          const last = options.prompt[options.prompt.length - 1];
          if (last?.role === "user") {
            attempt++;
            return toolCall(toolName, args, `call-${attempt}`);
          }
          if (attempt === 1) return hang(options.abortSignal);
          return text("pedido criado");
        },
      }),
  };
  return { provider, attempts: () => attempt };
}

/** Mesmo roteiro para o provedor-agente (assinaturas). */
function agentTimeoutAfterTool(toolName: string, args: unknown): AgentProvider {
  let attempt = 0;
  return {
    type: "agent",
    listModels: async () => [],
    testConnection: async () => ({ ok: true }),
    runAttempt: async (req: AgentAttemptRequest) => {
      attempt++;
      await req.tools.find((t) => t.name === toolName)?.execute(args);
      if (attempt === 1) return hang(req.signal);
      return {
        text: "pedido criado",
        hitStepLimit: false,
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    },
  };
}

function config(): AttendantConfig {
  const c = defaultAttendantConfig("Ana");
  c.model.providerId = "p1";
  c.model.model = "eco";
  return c;
}

const contact = (t: string): ChatMessage => ({ role: "contact", text: t, at: new Date() });

const input = (provider: ModelProvider, tools: Record<string, BotTool>): TurnInput => ({
  config: config(),
  attendantName: "Ana",
  provider,
  fallbackProvider: null,
  history: [],
  incoming: [contact("quero fazer um pedido")],
  extraContext: [],
  tools,
  contextTokenBudget: 24_000,
});

/**
 * O prazo da tentativa cobre também a execução da ferramenta: com folga, a 1ª tentativa só
 * estoura depois do resultado (máquina carregada não corta a ferramenta no meio).
 */
const fast = { sleep: async () => {}, attemptTimeoutMs: 1_000 };
/** Ferramenta com POST de verdade (rede local): mais folga ainda. */
const slowTool = { sleep: async () => {}, attemptTimeoutMs: 3_000 };

/** Ferramenta que conta execuções. */
function counting(reuseOnRetry: boolean | undefined, result: unknown = { ok: true, id: 42 }) {
  let runs = 0;
  const tool: BotTool = {
    description: "Cria um pedido",
    inputSchema: z.object({ nome: z.string() }),
    execute: async () => {
      runs++;
      return result;
    },
    ...(reuseOnRetry === undefined ? {} : { reuseOnRetry }),
  };
  return { tool, runs: () => runs };
}

// Servidor HTTP de verdade: conta os POSTs recebidos.
let server: Server;
let port = 0;
let posts: string[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      if (req.method === "POST") posts.push(body);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ criado: true, numero: posts.length }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});
beforeEach(() => {
  posts = [];
});

const lookup: LookupAll = async (host) => {
  if (host.endsWith(".exemplo.test")) return [{ address: "127.0.0.1" }];
  throw new Error("ENOTFOUND");
};
const testFetch = () =>
  createGuardedFetch({ allowPrivate: false, lookup, testOnlyAllowAddresses: ["127.0.0.1"] });

function postTool() {
  const tool = buildHttpTool(
    {
      name: "criar",
      description: "Cria um pedido",
      inputSchema: {
        type: "object",
        properties: { nome: { type: "string" } },
        required: ["nome"],
      },
      method: "POST",
      urlTemplate: `http://api.exemplo.test:${port}/pedidos`,
      headers: [],
      bodyTemplate: { nome: "{{nome}}" },
      timeoutMs: 5_000,
      allowedHosts: ["api.exemplo.test"],
    },
    {},
    { fetch: testFetch() },
  );
  return { ...tool, reuseOnRetry: true };
}

describe("runTurn: resultado reutilizado entre tentativas", () => {
  it("POST seguido de timeout do modelo: a 2ª tentativa não repete o POST e grava reused", async () => {
    const { provider, attempts } = timeoutAfterTool("loja__criar", { nome: "pizza" });
    const r = await runTurn({ ...input(provider, { loja__criar: postTool() }), ...slowTool });
    expect(attempts()).toBe(2);
    expect(r.status).toBe("ok");
    expect(r.replyText).toBe("pedido criado");
    expect(posts).toEqual(['{"nome":"pizza"}']);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({
      name: "loja__criar",
      reused: true,
      error: null,
      output: { status: 201, body: { criado: true, numero: 1 } },
    });
    expect(sanitizeSteps(r.steps, [])[0]).toMatchObject({ reused: true });
  });

  it("provedor-agente: mesmo comportamento", async () => {
    const t = counting(true);
    const r = await runTurn({
      ...input(agentTimeoutAfterTool("loja__criar", { nome: "pizza" }), { loja__criar: t.tool }),
      ...fast,
    });
    expect(r.status).toBe("ok");
    expect(t.runs()).toBe(1);
    expect(r.steps).toEqual([expect.objectContaining({ name: "loja__criar", reused: true })]);
  });

  it("ferramenta GET (sem reuseOnRetry) roda de novo na 2ª tentativa", async () => {
    const { provider } = timeoutAfterTool("loja__ver", { nome: "pizza" });
    const t = counting(false);
    const r = await runTurn({ ...input(provider, { loja__ver: t.tool }), ...fast });
    expect(r.status).toBe("ok");
    expect(t.runs()).toBe(2);
    expect(r.steps[0]?.reused).toBeUndefined();
  });

  it("argumentos diferentes não reutilizam (chave = nome + JSON canônico)", async () => {
    const t = counting(true);
    const cache = memoryToolCache();
    const base = input(agentTimeoutAfterTool("x", {}), { loja__criar: t.tool });
    const call = (args: unknown) =>
      runTurn({
        ...base,
        provider: {
          type: "agent",
          listModels: async () => [],
          testConnection: async () => ({ ok: true }),
          runAttempt: async (req) => {
            await req.tools.find((x) => x.name === "loja__criar")?.execute(args);
            return { text: "ok", hitStepLimit: false, usage: { inputTokens: 1, outputTokens: 1 } };
          },
        },
        toolCache: cache,
        ...fast,
      });
    await call({ nome: "pizza", extra: { b: 1, a: 2 } });
    // mesma coisa com as chaves em outra ordem → reutiliza
    const again = await call({ extra: { a: 2, b: 1 }, nome: "pizza" });
    expect(again.steps[0]?.reused).toBe(true);
    const other = await call({ nome: "esfiha" });
    expect(other.steps[0]?.reused).toBeUndefined();
    expect(t.runs()).toBe(2);
  });

  it("falha da ferramenta não é guardada: a tentativa seguinte chama de novo", async () => {
    const { provider } = timeoutAfterTool("loja__criar", { nome: "pizza" });
    const t = counting(true, { erro: "falha_http", mensagem: "a API respondeu 503", status: 503 });
    const r = await runTurn({ ...input(provider, { loja__criar: t.tool }), ...fast });
    expect(t.runs()).toBe(2);
    expect(r.steps[0]).toMatchObject({ error: "falha_http: a API respondeu 503" });
  });

  it("cache externo (retentativa do job): outro runTurn com o mesmo cache reutiliza", async () => {
    const cache = memoryToolCache();
    const once = async () => {
      const agent: AgentProvider = {
        type: "agent",
        listModels: async () => [],
        testConnection: async () => ({ ok: true }),
        runAttempt: async (req) => {
          await req.tools.find((x) => x.name === "loja__criar")?.execute({ nome: "pizza" });
          return { text: "ok", hitStepLimit: false, usage: { inputTokens: 1, outputTokens: 1 } };
        },
      };
      return runTurn({
        ...input(agent, { loja__criar: postTool() }),
        toolCache: cache,
        ...slowTool,
      });
    };
    const first = await once();
    const second = await once();
    expect(posts).toHaveLength(1);
    expect(first.steps[0]?.reused).toBeUndefined();
    expect(second.steps[0]).toMatchObject({ reused: true, output: { status: 201 } });
  });

  it("cache fora do ar não impede a chamada", async () => {
    const t = counting(true);
    const down = async (): Promise<never> => {
      throw new Error("valkey caiu");
    };
    const broken: ToolResultCache = { get: down, set: down, setIfAbsent: down, delete: down };
    const { provider } = timeoutAfterTool("loja__criar", { nome: "pizza" });
    const r = await runTurn({
      ...input(provider, { loja__criar: t.tool }),
      toolCache: broken,
      ...fast,
    });
    expect(r.status).toBe("ok");
    expect(t.runs()).toBe(2);
  });
});

/** Provedor-agente que só chama `toolName(args)` e responde "ok". */
function callsOnce(toolName: string, args: unknown): AgentProvider {
  return {
    type: "agent",
    listModels: async () => [],
    testConnection: async () => ({ ok: true }),
    runAttempt: async (req) => {
      await req.tools.find((x) => x.name === toolName)?.execute(args);
      return { text: "ok", hitStepLimit: false, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
}

const UNCERTAIN_ERROR = "chamada_incerta: a chamada anterior pode ter sido concluída";

describe("runTurn: marcador in_flight (chamada incerta)", () => {
  const key = toolCacheKey("loja__criar", { nome: "pizza" });

  it("marcador presente: não chama execute, devolve chamada_incerta e erro no passo", async () => {
    const cache = memoryToolCache();
    await cache.set(key, { inFlight: true });
    const t = counting(true);
    const r = await runTurn({
      ...input(callsOnce("loja__criar", { nome: "pizza" }), { loja__criar: t.tool }),
      toolCache: cache,
      ...fast,
    });
    expect(t.runs()).toBe(0);
    expect(r.steps).toHaveLength(1);
    expect(r.steps[0]).toMatchObject({ output: UNCERTAIN_CALL_RESULT, error: UNCERTAIN_ERROR });
    expect(r.steps[0]?.reused).toBeUndefined();
  });

  it("tempo esgotado do conector (incerto): a 2ª tentativa do turno não repete", async () => {
    const { provider } = timeoutAfterTool("loja__criar", { nome: "pizza" });
    const t = counting(true, { erro: "tempo_esgotado", mensagem: "a API não respondeu em 5 s" });
    const cache = memoryToolCache();
    const r = await runTurn({
      ...input(provider, { loja__criar: t.tool }),
      toolCache: cache,
      ...fast,
    });
    expect(t.runs()).toBe(1);
    expect(r.steps[0]).toMatchObject({ error: UNCERTAIN_ERROR });
    expect(await cache.get(key)).toEqual({ inFlight: true });
  });

  it("exceção/teto externo (incerto): o marcador fica e o próximo turno não repete", async () => {
    const cache = memoryToolCache();
    let runs = 0;
    const hangs: BotTool = {
      description: "Cria um pedido",
      inputSchema: z.object({ nome: z.string() }),
      reuseOnRetry: true,
      execute: () => {
        runs++;
        return new Promise(() => {});
      },
    };
    const once = () =>
      runTurn({
        ...input(callsOnce("loja__criar", { nome: "pizza" }), { loja__criar: hangs }),
        toolCache: cache,
        ...fast,
        toolTimeoutMs: 50,
      });
    const first = await once();
    expect(first.steps[0]?.error).toContain("TurnTimeoutError");
    const second = await once();
    expect(runs).toBe(1);
    expect(second.steps[0]).toMatchObject({ error: UNCERTAIN_ERROR });
  });

  it.each([
    ["falha_http com status", { erro: "falha_http", mensagem: "status 422", status: 422 }],
    ["argumentos_invalidos", { erro: "argumentos_invalidos", mensagem: "falta nome" }],
    ["falha_ferramenta (MCP isError)", { erro: "falha_ferramenta", mensagem: "erro" }],
  ])("falha determinística (%s) apaga o marcador e a nova chamada executa", async (_, result) => {
    const cache = memoryToolCache();
    const t = counting(true, result);
    const once = () =>
      runTurn({
        ...input(callsOnce("loja__criar", { nome: "pizza" }), { loja__criar: t.tool }),
        toolCache: cache,
        ...fast,
      });
    await once();
    expect(await cache.get(key)).toBeUndefined();
    const again = await once();
    expect(t.runs()).toBe(2);
    expect(again.steps[0]?.error).not.toBe(UNCERTAIN_ERROR);
  });

  it("falha_http sem status (rede) é incerta: o marcador fica", async () => {
    const cache = memoryToolCache();
    const t = counting(true, { erro: "falha_http", mensagem: "não foi possível falar com a API" });
    await runTurn({
      ...input(callsOnce("loja__criar", { nome: "pizza" }), { loja__criar: t.tool }),
      toolCache: cache,
      ...fast,
    });
    expect(await cache.get(key)).toEqual({ inFlight: true });
  });

  it("sucesso grava { ok, output } sem segredo (o POST real devolve a saída já redigida)", async () => {
    const cache = memoryToolCache();
    const tool = buildHttpTool(
      {
        name: "criar",
        description: "Cria um pedido",
        inputSchema: { type: "object", properties: { nome: { type: "string" } } },
        method: "POST",
        urlTemplate: `http://api.exemplo.test:${port}/pedidos`,
        headers: [{ name: "Authorization", value: null, secretRef: "token" }],
        bodyTemplate: { nome: "{{nome}}" },
        timeoutMs: 5_000,
        allowedHosts: ["api.exemplo.test"],
      },
      { token: "segredo-marcador-9182" },
      { fetch: testFetch() },
    );
    const r = await runTurn({
      ...input(callsOnce("loja__criar", { nome: "pizza" }), {
        loja__criar: { ...tool, reuseOnRetry: true },
      }),
      toolCache: cache,
      ...slowTool,
    });
    expect(r.steps[0]?.error).toBeNull();
    const stored = await cache.get(key);
    expect(stored).toMatchObject({ ok: true, output: { status: 201 } });
    expect(JSON.stringify(stored)).not.toContain("segredo-marcador-9182");
  });
});

describe("runTurn: tempo limite próprio da ferramenta", () => {
  /** Ferramenta que termina em `ms`. */
  const delayed = (ms: number, timeoutMs?: number): BotTool => ({
    description: "Consulta lenta",
    inputSchema: z.object({}),
    execute: () => new Promise((r) => setTimeout(() => r({ pronto: true }), ms)),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const run = (bot: BotTool) =>
    runTurn({
      ...input(callsOnce("api__ver", {}), { api__ver: bot }),
      ...slowTool,
      // Escala reduzida de "20 s padrão vs. 25 s do conector".
      toolTimeoutMs: 100,
    });

  it("timeoutMs maior que o toolTimeoutMs: não é cortada no teto padrão", async () => {
    const r = await run(delayed(300, 400));
    expect(r.steps[0]).toMatchObject({ error: null, output: { pronto: true } });
  });

  it("sem timeoutMs: o teto padrão continua valendo", async () => {
    const r = await run(delayed(300));
    expect(r.steps[0]?.error).toContain("TurnTimeoutError");
  });
});
