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
import type { ModelProvider } from "../providers/types.ts";
import { builtinTools, type TurnFlags } from "./builtin-tools.ts";
import { buildSystemText, MAX_IMAGE_BYTES, toModelMessages } from "./context.ts";
import { estimateTextTokens, estimateTokens, trimHistory } from "./history-budget.ts";
import type { BotTool, ChatMessage, TurnInput, TurnResult, TurnStep } from "./types.ts";

export const MAX_TOOL_STEPS = 6;
/** Esperas antes da 2ª e da 3ª tentativa de cada modelo. */
export const RETRY_WAITS_MS = [500, 1500] as const;
export const MODEL_FAILURE_REASON = "falha_do_modelo";
export const STEP_LIMIT_REASON = "limite_de_passos";
export const EMPTY_REPLY_REASON = "resposta_vazia";
export const DEFAULT_ATTEMPT_TIMEOUT_MS = 60_000;
export const DEFAULT_TOOL_TIMEOUT_MS = 20_000;
const MAX_ERROR_CHARS = 200;
const TOOL_ERROR_RESULT = { erro: "a ferramenta falhou; continue sem esse resultado" };

export type RunTurnOptions = {
  /** Injetável para os testes não esperarem de verdade. */
  sleep?: (ms: number) => Promise<void>;
  /** Tempo máximo de cada tentativa (todas as etapas do laço). Padrão 60 s. */
  attemptTimeoutMs?: number;
  /** Tempo máximo de cada chamada de ferramenta extra. Padrão 20 s. */
  toolTimeoutMs?: number;
};

export class TurnTimeoutError extends Error {
  override name = "TurnTimeoutError";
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

/** Envolve uma `BotTool` numa ferramenta do AI SDK que registra o passo e nunca lança. */
function wrapTool(name: string, bot: BotTool, steps: TurnStep[], timeoutMs: number | null) {
  return tool({
    description: bot.description,
    inputSchema: bot.inputSchema as z.ZodType<unknown>,
    execute: async (input: unknown) => {
      const started = performance.now();
      try {
        const run = bot.execute(input);
        const output = await (timeoutMs === null
          ? run
          : withTimeout(run, timeoutMs, `ferramenta ${name}`));
        steps.push({ type: "tool_call", name, input, output, error: null, ms: elapsed(started) });
        return output;
      } catch (err) {
        const error = sanitizeError(err);
        steps.push({ type: "tool_call", name, input, output: null, error, ms: elapsed(started) });
        return TOOL_ERROR_RESULT;
      }
    },
  });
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
  const tools: ToolSet = {};
  for (const [name, bot] of Object.entries(input.tools)) {
    tools[name] = wrapTool(name, bot, steps, ctx.toolTimeoutMs);
  }
  for (const [name, bot] of Object.entries(builtinTools(input.config, flags))) {
    tools[name] = wrapTool(name, bot, steps, null);
  }

  const effort = input.config.model.effort;
  const controller = new AbortController();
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
  const result = await withTimeout(call, ctx.attemptTimeoutMs, "tentativa", controller);
  return {
    text: result.text.trim(),
    hitStepLimit: result.stoppedBy === "stop-condition",
    flags,
    steps,
  };
}

/** Até 3 tentativas do mesmo modelo; devolve o resultado ou o último erro. */
async function withRetries(
  run: () => Promise<Attempt>,
  sleep: (ms: number) => Promise<void>,
): Promise<{ ok: true; attempt: Attempt } | { ok: false; error: unknown }> {
  let lastError: unknown;
  for (let i = 0; i <= RETRY_WAITS_MS.length; i++) {
    if (i > 0) await sleep(RETRY_WAITS_MS[i - 1] as number);
    try {
      return { ok: true, attempt: await run() };
    } catch (err) {
      lastError = err;
    }
  }
  return { ok: false, error: lastError };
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
  };

  const principalModel = config.model.model ?? "";
  const errors: string[] = [];

  const principal = await withRetries(
    () => attemptOnce(ctx, input.provider, principalModel),
    sleep,
  );
  if (principal.ok) return finish(ctx, principal.attempt, principalModel, false);
  errors.push(`principal: ${sanitizeError(principal.error)}`);

  const fallbackModel = config.model.fallback?.model;
  const fallbackProvider = input.fallbackProvider;
  if (fallbackModel && fallbackProvider) {
    const fallback = await withRetries(
      () => attemptOnce(ctx, fallbackProvider, fallbackModel),
      sleep,
    );
    if (fallback.ok) return finish(ctx, fallback.attempt, fallbackModel, true);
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
  };
}
