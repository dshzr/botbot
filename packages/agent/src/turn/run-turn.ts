import { APICallError, generateText, isStepCount, type ToolSet, tool } from "ai";
import type { z } from "zod";
import type { ModelProvider } from "../providers/types.ts";
import { builtinTools, type TurnFlags } from "./builtin-tools.ts";
import { buildSystemText, toModelMessages } from "./context.ts";
import { estimateTextTokens, estimateTokens, trimHistory } from "./history-budget.ts";
import type { BotTool, ChatMessage, TurnInput, TurnResult, TurnStep } from "./types.ts";

export const MAX_TOOL_STEPS = 6;
/** Esperas antes da 2ª e da 3ª tentativa de cada modelo. */
export const RETRY_WAITS_MS = [500, 1500] as const;
export const MODEL_FAILURE_REASON = "falha_do_modelo";
const MAX_ERROR_CHARS = 200;
const TOOL_ERROR_RESULT = { erro: "a ferramenta falhou; continue sem esse resultado" };

export type RunTurnOptions = {
  /** Injetável para os testes não esperarem de verdade. */
  sleep?: (ms: number) => Promise<void>;
};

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
  usage: TurnResult["usage"];
  flags: TurnFlags;
  steps: TurnStep[];
};

/** Envolve uma `BotTool` numa ferramenta do AI SDK que registra o passo e nunca lança. */
function wrapTool(name: string, bot: BotTool, steps: TurnStep[]) {
  return tool({
    description: bot.description,
    inputSchema: bot.inputSchema as z.ZodType<unknown>,
    execute: async (input: unknown) => {
      const started = performance.now();
      try {
        const output = await bot.execute(input);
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

async function attemptOnce(
  input: TurnInput,
  provider: ModelProvider,
  modelId: string,
  instructions: string,
  messages: ChatMessage[],
): Promise<Attempt> {
  // Estado novo a cada tentativa: uma tentativa que falhou não deixa handoff/passos.
  const flags: TurnFlags = { handoff: null, close: false };
  const steps: TurnStep[] = [];
  const tools: ToolSet = {};
  const all = { ...input.tools, ...builtinTools(input.config, flags) };
  for (const [name, bot] of Object.entries(all)) tools[name] = wrapTool(name, bot, steps);

  const result = await generateText({
    model: provider.languageModel(modelId),
    instructions,
    messages: toModelMessages(messages, input.config.multimodal.images),
    tools,
    stopWhen: isStepCount(MAX_TOOL_STEPS),
    maxOutputTokens: input.config.model.maxOutputTokens,
    maxRetries: 0, // as tentativas são controladas aqui (esperas 500/1500 e reserva)
  });
  return {
    text: result.text.trim(),
    usage: {
      inputTokens: result.totalUsage.inputTokens ?? 0,
      outputTokens: result.totalUsage.outputTokens ?? 0,
    },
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
  const messages = [...history, ...input.incoming];

  const principalModel = config.model.model ?? "";
  const errors: string[] = [];

  const principal = await withRetries(
    () => attemptOnce(input, input.provider, principalModel, instructions, messages),
    sleep,
  );
  if (principal.ok) return finish(input, principal.attempt, principalModel, false);
  errors.push(`principal: ${sanitizeError(principal.error)}`);

  const fallbackModel = config.model.fallback?.model;
  const fallbackProvider = input.fallbackProvider;
  if (fallbackModel && fallbackProvider) {
    const fallback = await withRetries(
      () => attemptOnce(input, fallbackProvider, fallbackModel, instructions, messages),
      sleep,
    );
    if (fallback.ok) return finish(input, fallback.attempt, fallbackModel, true);
    errors.push(`reserva: ${sanitizeError(fallback.error)}`);
  }

  return {
    replyText: config.prompt.unknownAnswerMessage,
    handoff: { reason: MODEL_FAILURE_REASON },
    close: false,
    steps: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    model: fallbackModel && fallbackProvider ? fallbackModel : principalModel,
    usedFallback: false,
    status: "error",
    error: errors.join("; "),
  };
}

function finish(
  input: TurnInput,
  attempt: Attempt,
  model: string,
  usedFallback: boolean,
): TurnResult {
  const { prompt, safety } = input.config;
  // Sem texto (ex.: limite de passos atingido): despedida se encerrou, senão "não sei".
  const replyText =
    attempt.text ||
    (attempt.flags.close ? (safety.farewellMessage ?? "") : prompt.unknownAnswerMessage);
  return {
    replyText,
    handoff: attempt.flags.handoff,
    close: attempt.flags.close,
    steps: attempt.steps,
    usage: attempt.usage,
    model,
    usedFallback,
    status: usedFallback ? "fallback" : "ok",
    error: null,
  };
}
