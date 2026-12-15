import {
  APICallError,
  createDownload,
  type Experimental_DownloadFunction as DownloadFunction,
  generateText,
  isStepCount,
  type ToolSet,
  tool,
} from "ai";
import type { z } from "zod";
import { guardedFetch } from "../providers/ssrf.ts";
import {
  type AgentTool,
  type AiSdkProvider,
  type ModelProvider,
  SubscriptionNotConnectedError,
} from "../providers/types.ts";
import { builtinTools, type TurnFlags } from "./builtin-tools.ts";
import {
  agentImages,
  buildAgentTranscript,
  buildSystemText,
  MAX_IMAGE_BYTES,
  toModelMessages,
} from "./context.ts";
import { estimateTextTokens, estimateTokens, trimHistory } from "./history-budget.ts";
import type { BotTool, ChatMessage, TurnInput, TurnResult, TurnStep } from "./types.ts";

export const MAX_TOOL_STEPS = 6;
/** Esperas antes da 2ª e da 3ª tentativa de cada modelo. */
export const RETRY_WAITS_MS = [500, 1500] as const;
export const MODEL_FAILURE_REASON = "falha_do_modelo";
export const STEP_LIMIT_REASON = "limite_de_passos";
export const EMPTY_REPLY_REASON = "resposta_vazia";
/** `error` do resultado quando o turno foi cancelado (`signal`). */
export const ABORTED_ERROR = "aborted";
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;
export const DEFAULT_TOOL_TIMEOUT_MS = 20_000;
/** Folga do teto externo sobre o `timeoutMs` da ferramenta (que aborta a chamada de verdade). */
export const TOOL_TIMEOUT_GRACE_MS = 2_000;
const MAX_ERROR_CHARS = 200;
const TOOL_ERROR_RESULT = { erro: "a ferramenta falhou; continue sem esse resultado" };

export type RunTurnOptions = {
  /** Injetável para os testes não esperarem de verdade. */
  sleep?: (ms: number) => Promise<void>;
  /** Tempo máximo de cada tentativa (todas as etapas do laço). Padrão 60 s. */
  attemptTimeoutMs?: number;
  /**
   * Tempo máximo de cada chamada de ferramenta extra sem `timeoutMs` próprio. Padrão 20 s. Com
   * `timeoutMs`, o teto é `timeoutMs + TOOL_TIMEOUT_GRACE_MS` (a ferramenta aborta antes).
   */
  toolTimeoutMs?: number;
  /**
   * Cancela o turno (ex.: o cliente fechou a conexão). Aborta a tentativa em curso e a espera
   * entre tentativas; não tenta de novo nem usa a reserva. Resultado: `status: "error"`,
   * `error: "aborted"`, sem handoff.
   */
  signal?: AbortSignal;
  /**
   * Resultados das ferramentas com efeito colateral (`reuseOnRetry`) já executadas neste turno.
   * Padrão: em memória, vale entre as tentativas desta chamada. O worker passa um guardado no
   * Valkey para valer também na nova tentativa do job.
   */
  toolCache?: ToolResultCache;
};

/**
 * Cache por turno: chave = nome da ferramenta + argumentos em JSON canônico. Valores gravados
 * pelo `runTurn`: `{ inFlight: true }` (chamada começou e não terminou com certeza) e
 * `{ ok: true, output }` (sucesso, reutilizável). Nunca guarda segredo: só a saída que a
 * ferramenta já devolveu ao modelo.
 */
export type ToolResultCache = {
  get(key: string): Promise<unknown | undefined>;
  set(key: string, value: unknown): Promise<void>;
  /** Grava só se a chave ainda não existe, de forma atômica. `true` = gravou. */
  setIfAbsent(key: string, value: unknown): Promise<boolean>;
  delete(key: string): Promise<void>;
};

export function memoryToolCache(): ToolResultCache {
  const map = new Map<string, unknown>();
  return {
    get: async (key) => (map.has(key) ? structuredClone(map.get(key)) : undefined),
    set: async (key, value) => {
      map.set(key, structuredClone(value));
    },
    setIfAbsent: async (key, value) => {
      if (map.has(key)) return false;
      map.set(key, structuredClone(value));
      return true;
    },
    delete: async (key) => {
      map.delete(key);
    },
  };
}

/** Marcador de chamada em andamento (ou que terminou sem certeza: tempo esgotado, rede). */
const IN_FLIGHT_MARK = { inFlight: true } as const;
/**
 * Resultado de uma nova chamada com os mesmos argumentos enquanto o marcador existe: não repete
 * (a anterior pode ter criado o pedido, cobrado...). Vira erro do passo (passa por
 * `onToolFailure`).
 */
export const UNCERTAIN_CALL_RESULT = {
  erro: "chamada_incerta",
  mensagem: "a chamada anterior pode ter sido concluída",
} as const;

type CacheEntry = { kind: "ok"; output: unknown } | { kind: "in_flight" } | null;

function readEntry(value: unknown): CacheEntry {
  if (!value || typeof value !== "object") return null;
  const v = value as { ok?: unknown; output?: unknown; inFlight?: unknown };
  if (v.ok === true && "output" in v) return { kind: "ok", output: v.output };
  if (v.inFlight === true) return { kind: "in_flight" };
  return null;
}

/** Erros dos conectores em que a chamada certamente não teve efeito ou teve resposta de erro. */
const DETERMINISTIC_CODES = new Set([
  "argumentos_invalidos",
  "dominio_nao_permitido",
  "endereco_nao_permitido",
  "falha_ferramenta",
]);

/**
 * Falha determinística: validação antes de enviar, destino bloqueado, ou a API respondeu com
 * erro (`falha_http` com `status`, MCP com `isError`). Pode tentar de novo. Tempo esgotado,
 * erro de rede, resposta grande demais e exceções são incertos: o efeito pode ter acontecido.
 */
function isDeterministicFailure(output: unknown): boolean {
  if (!output || typeof output !== "object") return false;
  const { erro, status } = output as { erro?: unknown; status?: unknown };
  if (typeof erro !== "string") return false;
  if (DETERMINISTIC_CODES.has(erro)) return true;
  return erro === "falha_http" && typeof status === "number";
}

/** JSON com as chaves dos objetos em ordem (mesmo argumento → mesmo texto). */
export function canonicalJson(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, norm((v as Record<string, unknown>)[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(norm(value ?? null)) ?? "null";
}

export const toolCacheKey = (name: string, input: unknown) =>
  `${name}\u0000${canonicalJson(input)}`;

/** Resultado de erro das ferramentas de conector (`{ erro, mensagem }`): vira o erro do passo. */
function toolFailure(output: unknown): string | null {
  if (!output || typeof output !== "object") return null;
  const { erro, mensagem } = output as { erro?: unknown; mensagem?: unknown };
  if (typeof erro !== "string" || typeof mensagem !== "string") return null;
  return scrubSecrets(`${erro}: ${mensagem}`).slice(0, MAX_ERROR_CHARS);
}

export class TurnTimeoutError extends Error {
  override name = "TurnTimeoutError";
}

class TurnAbortedError extends Error {
  override name = "TurnAbortedError";
}

/** Rejeita com `TurnAbortedError` assim que `signal` abortar (mesmo que `promise` ignore o sinal). */
async function raceAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) throw new TurnAbortedError(ABORTED_ERROR);
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new TurnAbortedError(ABORTED_ERROR));
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Erro que vale repetir no mesmo modelo. `APICallError` usa o `isRetryable` do SDK (408, 409,
 * 429 e 5xx); outros 4xx (chave inválida, pedido recusado) não melhoram com nova tentativa.
 * Erros sem status (rede, tempo limite) contam como transitórios.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof SubscriptionNotConnectedError) return false;
  if (APICallError.isInstance(error)) return error.isRetryable;
  return true;
}

/**
 * Defesa em profundidade: se alguma URL ainda chegar ao prompt, o AI SDK a baixa pelo
 * `fetch` protegido contra SSRF, com limite de 10 MB (em vez do `fetch` global e 2 GiB).
 */
export const guardedDownload: DownloadFunction = createDownload({
  fetch: guardedFetch,
  maxBytes: MAX_IMAGE_BYTES,
});

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Remove de um texto de erro o que pode ser segredo: `Bearer …`, `chave=…`, prefixos
 * conhecidos de chave (`sk-…`, `AIza…`) e qualquer sequência longa parecida com token.
 */
export function scrubSecrets(text: string): string {
  return text
    .replace(/bearer\s+\S+/gi, "Bearer ••••")
    .replace(
      /\b(api[-_]?key|x-api-key|key|token|secret|password|authorization)(["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
      "$1$2••••",
    )
    .replace(/\b(sk|pk|rk|gsk|xai|AIza)[-_A-Za-z0-9]{6,}/g, "••••")
    .replace(/[A-Za-z0-9_\-+/=]{24,}/g, "••••");
}

/** Mensagem curta e segura: de `APICallError` só o status (nunca `responseBody`/mensagem). */
export function sanitizeError(error: unknown): string {
  if (APICallError.isInstance(error)) {
    return `${error.name}: HTTP ${error.statusCode ?? "sem_status"}`;
  }
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  return scrubSecrets(`${name}: ${message}`).slice(0, MAX_ERROR_CHARS);
}

type Attempt = {
  text: string;
  /** O laço parou pelo limite de passos (não porque o modelo terminou). */
  hitStepLimit: boolean;
  flags: TurnFlags;
  steps: TurnStep[];
};

type Usage = TurnResult["usage"];

/** Rejeita com `TurnTimeoutError` se `promise` não terminar em `ms`. */
async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  controller?: AbortController,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new TurnTimeoutError(`${label} passou de ${ms} ms`);
      controller?.abort(err);
      reject(err);
    }, ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Executa uma `BotTool` registrando o passo; nunca lança (erro e tempo limite viram o resultado
 * `TOOL_ERROR_RESULT`).
 */
async function runBotTool(
  name: string,
  bot: BotTool,
  input: unknown,
  steps: TurnStep[],
  timeoutMs: number | null,
  cache: ToolResultCache | null,
): Promise<unknown> {
  const started = performance.now();
  const key = bot.reuseOnRetry && cache ? toolCacheKey(name, input) : null;
  const reuse = (output: unknown) => {
    steps.push({
      type: "tool_call",
      name,
      input,
      output,
      error: null,
      ms: elapsed(started),
      reused: true,
    });
    return output;
  };
  const uncertain = () => {
    const output = structuredClone(UNCERTAIN_CALL_RESULT);
    steps.push({
      type: "tool_call",
      name,
      input,
      output,
      error: toolFailure(output),
      ms: elapsed(started),
    });
    return output;
  };
  // Marcador gravado por esta chamada (`false`: cache fora do ar, chama sem proteção).
  let marked = false;
  if (key && cache) {
    // Cache fora do ar não impede a chamada (só perde a proteção contra repetição).
    const claimed = await cache.setIfAbsent(key, IN_FLIGHT_MARK).catch(() => null);
    if (claimed === false) {
      const entry = readEntry(await cache.get(key).catch(() => undefined));
      if (entry?.kind === "ok") return reuse(entry.output);
      return uncertain();
    }
    marked = claimed === true;
  }
  try {
    const run = bot.execute(input);
    const output = await (timeoutMs === null
      ? run
      : withTimeout(run, timeoutMs, `ferramenta ${name}`));
    const error = toolFailure(output);
    if (key && cache && marked) {
      if (error === null) await cache.set(key, { ok: true, output }).catch(() => {});
      else if (isDeterministicFailure(output)) await cache.delete(key).catch(() => {});
      // incerta: o marcador fica até o TTL
    }
    steps.push({ type: "tool_call", name, input, output, error, ms: elapsed(started) });
    return output;
  } catch (err) {
    // Exceção ou teto de tempo: incerta, o marcador fica.
    const error = sanitizeError(err);
    steps.push({ type: "tool_call", name, input, output: null, error, ms: elapsed(started) });
    return TOOL_ERROR_RESULT;
  }
}

/** Envolve uma `BotTool` numa ferramenta do AI SDK que registra o passo e nunca lança. */
function wrapTool(
  name: string,
  bot: BotTool,
  steps: TurnStep[],
  timeoutMs: number | null,
  cache: ToolResultCache | null,
) {
  return tool({
    description: bot.description,
    inputSchema: bot.inputSchema as z.ZodType<unknown>,
    execute: (input: unknown) => runBotTool(name, bot, input, steps, timeoutMs, cache),
  });
}

/** Mesma coisa para o provedor-agente: o agente chama `execute`, que valida, registra e nunca lança. */
function wrapAgentTool(
  name: string,
  bot: BotTool,
  steps: TurnStep[],
  timeoutMs: number | null,
  cache: ToolResultCache | null,
): AgentTool {
  const guarded: BotTool = {
    ...bot,
    execute: async (input) => bot.execute(bot.inputSchema.parse(input)),
  };
  return {
    name,
    description: bot.description,
    inputSchema: bot.inputSchema,
    execute: (input) => runBotTool(name, guarded, input, steps, timeoutMs, cache),
  };
}

const elapsed = (started: number) => Math.round(performance.now() - started);

type AttemptContext = {
  input: TurnInput;
  instructions: string;
  messages: ChatMessage[];
  attemptTimeoutMs: number;
  toolTimeoutMs: number;
  /** Uso somado do turno inteiro, inclusive de tentativas que falharam. */
  usage: Usage;
  signal: AbortSignal | undefined;
  /** Provedores que lançaram `SubscriptionNotConnectedError`. */
  notConnected: TurnResult["notConnected"];
  toolCache: ToolResultCache;
};

async function attemptOnce(
  ctx: AttemptContext,
  provider: ModelProvider,
  modelId: string,
): Promise<Attempt> {
  const { input } = ctx;
  // Estado novo a cada tentativa: uma tentativa que falhou não deixa handoff/passos.
  const flags: TurnFlags = { handoff: null, close: false };
  const steps: TurnStep[] = [];
  const botTools: [string, BotTool, number | null][] = [
    ...Object.entries(input.tools).map(([n, b]): [string, BotTool, number | null] => [
      n,
      b,
      b.timeoutMs === undefined ? ctx.toolTimeoutMs : b.timeoutMs + TOOL_TIMEOUT_GRACE_MS,
    ]),
    ...Object.entries(builtinTools(input.config, flags)).map(
      ([n, b]): [string, BotTool, number | null] => [n, b, null],
    ),
  ];

  const effort = input.config.model.effort;
  const controller = new AbortController();
  const outer = ctx.signal;
  const forwardAbort = () => controller.abort(outer?.reason);
  outer?.addEventListener("abort", forwardAbort, { once: true });

  try {
    let call: Promise<{ text: string; hitStepLimit: boolean }>;
    if (provider.type === "agent") {
      const result = provider.runAttempt({
        modelId,
        instructions: ctx.instructions,
        transcript: buildAgentTranscript(ctx.messages),
        images: input.config.multimodal.images ? agentImages(ctx.messages) : [],
        tools: botTools.map(([n, b, t]) => wrapAgentTool(n, b, steps, t, ctx.toolCache)),
        effort: effort ?? null,
        maxOutputTokens: input.config.model.maxOutputTokens,
        maxSteps: MAX_TOOL_STEPS,
        signal: controller.signal,
      });
      call = result.then((r) => {
        ctx.usage.inputTokens += r.usage.inputTokens;
        ctx.usage.outputTokens += r.usage.outputTokens;
        return r;
      });
    } else {
      const tools: ToolSet = {};
      for (const [n, b, t] of botTools) tools[n] = wrapTool(n, b, steps, t, ctx.toolCache);
      call = sdkCall(ctx, provider, modelId, tools, controller);
    }
    const result = await raceAbort(
      withTimeout(call, ctx.attemptTimeoutMs, "tentativa", controller),
      outer,
    );
    return { text: result.text.trim(), hitStepLimit: result.hitStepLimit, flags, steps };
  } finally {
    outer?.removeEventListener("abort", forwardAbort);
  }
}

/** Laço do AI SDK (provedores de API). */
function sdkCall(
  ctx: AttemptContext,
  provider: AiSdkProvider,
  modelId: string,
  tools: ToolSet,
  controller: AbortController,
): Promise<{ text: string; hitStepLimit: boolean }> {
  const { input } = ctx;
  const effort = input.config.model.effort;
  const call = generateText({
    model: provider.languageModel(modelId),
    instructions: ctx.instructions,
    messages: toModelMessages(ctx.messages, input.config.multimodal.images),
    tools,
    stopWhen: isStepCount(MAX_TOOL_STEPS),
    maxOutputTokens: input.config.model.maxOutputTokens,
    ...(effort ? { reasoning: effort } : {}),
    maxRetries: 0, // as tentativas são controladas aqui (esperas 500/1500 e reserva)
    abortSignal: controller.signal,
    experimental_download: guardedDownload,
    // Avisos (ex.: modelo sem suporte a `reasoning`) não vão para o logger global.
    onWarning: () => {},
    onStepEnd: ({ usage }) => {
      ctx.usage.inputTokens += usage.inputTokens ?? 0;
      ctx.usage.outputTokens += usage.outputTokens ?? 0;
    },
  });
  return call.then((result) => ({
    text: result.text,
    hitStepLimit: result.stoppedBy === "stop-condition",
  }));
}

type RetryOutcome =
  | { ok: true; attempt: Attempt }
  | { ok: false; aborted: false; error: unknown }
  | { ok: false; aborted: true };

/**
 * Até 3 tentativas do mesmo modelo; devolve o resultado ou o último erro.
 * Erro não transitório encerra as tentativas desse modelo; cancelamento encerra tudo.
 */
async function withRetries(
  run: () => Promise<Attempt>,
  sleep: (ms: number) => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<RetryOutcome> {
  let lastError: unknown;
  for (let i = 0; i <= RETRY_WAITS_MS.length; i++) {
    try {
      if (i > 0) await raceAbort(sleep(RETRY_WAITS_MS[i - 1] as number), signal);
      if (signal?.aborted) return { ok: false, aborted: true };
      return { ok: true, attempt: await run() };
    } catch (err) {
      if (signal?.aborted) return { ok: false, aborted: true };
      lastError = err;
      if (!isTransientError(err)) break;
    }
  }
  return { ok: false, aborted: false, error: lastError };
}

/**
 * Um turno do atendente: transforma o bloco novo do contato numa resposta.
 * Nunca lança por falha do modelo: no pior caso devolve a mensagem "não sei" com handoff.
 */
export async function runTurn(input: TurnInput & RunTurnOptions): Promise<TurnResult> {
  const { config } = input;
  const sleep = input.sleep ?? realSleep;
  const instructions = buildSystemText(config, input.attendantName, input.extraContext);

  // O orçamento cobre sistema + mensagens novas + histórico; só o histórico é cortado.
  const fixed =
    estimateTextTokens(instructions) +
    input.incoming.reduce((sum, m) => sum + estimateTokens(m), 0);
  const history = trimHistory(
    input.history,
    Math.max(0, input.contextTokenBudget - fixed),
    estimateTokens,
  );
  const ctx: AttemptContext = {
    input,
    instructions,
    messages: [...history, ...input.incoming],
    attemptTimeoutMs: input.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS,
    toolTimeoutMs: input.toolTimeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
    usage: { inputTokens: 0, outputTokens: 0 },
    signal: input.signal,
    notConnected: [],
    toolCache: input.toolCache ?? memoryToolCache(),
  };

  const principalModel = config.model.model ?? "";
  const errors: string[] = [];

  const principal = await withRetries(
    () => attemptOnce(ctx, input.provider, principalModel),
    sleep,
    input.signal,
  );
  if (principal.ok) return finish(ctx, principal.attempt, principalModel, false);
  if (principal.aborted) return aborted(ctx, principalModel);
  if (principal.error instanceof SubscriptionNotConnectedError) ctx.notConnected.push("primary");
  errors.push(`principal: ${sanitizeError(principal.error)}`);

  const fallbackModel = config.model.fallback?.model;
  const fallbackProvider = input.fallbackProvider;
  if (fallbackModel && fallbackProvider) {
    const fallback = await withRetries(
      () => attemptOnce(ctx, fallbackProvider, fallbackModel),
      sleep,
      input.signal,
    );
    if (fallback.ok) return finish(ctx, fallback.attempt, fallbackModel, true);
    if (fallback.aborted) return aborted(ctx, fallbackModel);
    if (fallback.error instanceof SubscriptionNotConnectedError) ctx.notConnected.push("fallback");
    errors.push(`reserva: ${sanitizeError(fallback.error)}`);
  }

  return {
    replyText: config.prompt.unknownAnswerMessage,
    handoff: { reason: MODEL_FAILURE_REASON },
    close: false,
    steps: [],
    usage: ctx.usage,
    model: fallbackModel && fallbackProvider ? fallbackModel : principalModel,
    usedFallback: false,
    status: "error",
    error: errors.join("; "),
    notConnected: ctx.notConnected,
  };
}

/** Turno cancelado: nada a enviar, sem handoff (ninguém está esperando a resposta). */
function aborted(ctx: AttemptContext, model: string): TurnResult {
  return {
    replyText: "",
    handoff: null,
    close: false,
    steps: [],
    usage: { ...ctx.usage },
    model,
    usedFallback: false,
    status: "error",
    error: ABORTED_ERROR,
    notConnected: ctx.notConnected,
  };
}

/**
 * Resultado de uma tentativa que deu certo.
 * `replyText: ""` com `close: true` significa "não enviar nada" (encerrou sem despedida).
 */
function finish(
  ctx: AttemptContext,
  attempt: Attempt,
  model: string,
  usedFallback: boolean,
): TurnResult {
  const { prompt, safety } = ctx.input.config;
  let replyText = attempt.text;
  let handoff = attempt.flags.handoff;
  if (!replyText) {
    if (attempt.flags.close) {
      replyText = safety.farewellMessage ?? "";
    } else {
      // Sem resposta (ex.: limite de passos): "não sei" e passa para uma pessoa.
      replyText = prompt.unknownAnswerMessage;
      handoff ??= { reason: attempt.hitStepLimit ? STEP_LIMIT_REASON : EMPTY_REPLY_REASON };
    }
  }
  return {
    replyText,
    handoff,
    close: attempt.flags.close,
    steps: attempt.steps,
    usage: { ...ctx.usage },
    model,
    usedFallback,
    status: usedFallback ? "fallback" : "ok",
    error: null,
    notConnected: ctx.notConnected,
  };
}
