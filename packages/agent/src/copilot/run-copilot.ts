import { generateText, isStepCount, type ModelMessage, type ToolSet, tool } from "ai";
import type { z } from "zod";
import {
  type AgentTool,
  type AiSdkProvider,
  type ModelProvider,
  SubscriptionNotConnectedError,
} from "../providers/types.ts";
import { guardedDownload, sanitizeError } from "../turn/run-turn.ts";

/** P8-9: limites de um turno do Copiloto. */
export const COPILOT_MAX_TOOL_CALLS = 40;
export const COPILOT_TURN_TIMEOUT_MS = 10 * 60_000;
export const COPILOT_MAX_OUTPUT_TOKENS = 4096;

/** Cabeçalho do bloco novo no transcript dos provedores-agente (assinaturas). */
export const COPILOT_NEW_HEADER = "# Mensagem nova do dono (responda a ela)";

export type CopilotHistoryItem = {
  /** `sistema`: notas do runtime (resultado de confirmação, segredo preenchido, cancelamento). */
  role: "dono" | "copiloto" | "sistema";
  /** Já com os anexos embrulhados como dados não confiáveis. */
  text: string;
};

export type CopilotToolIo = {
  /** Encerra o turno depois desta chamada (pendência criada: confirmação, pergunta, segredo). */
  pause(): void;
  signal: AbortSignal;
};

export type CopilotRuntimeTool = {
  name: string;
  description: string;
  /** Objeto zod: validado aqui antes de `execute`. */
  inputSchema: z.ZodTypeAny;
  /** Nunca deveria lançar; se lançar, o modelo recebe um erro genérico. */
  execute(input: unknown, io: CopilotToolIo): Promise<unknown>;
};

export type RunCopilotInput = {
  provider: ModelProvider;
  modelId: string;
  instructions: string;
  /** Mais antigo primeiro; a última mensagem é a que o turno responde. */
  history: CopilotHistoryItem[];
  tools: CopilotRuntimeTool[];
  /** Parar (P8-9). */
  signal?: AbortSignal;
  maxToolCalls?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
  /** Texto de cada etapa do modelo assim que sai (vira `copilot.delta`). */
  onText?: (text: string) => void;
};

export type RunCopilotStatus = "ok" | "paused" | "aborted" | "timeout" | "limit" | "error";

export type RunCopilotResult = {
  status: RunCopilotStatus;
  text: string;
  /** Curto e sem segredos (`sanitizeError`). */
  error: string | null;
  toolCalls: number;
  usage: { inputTokens: number; outputTokens: number };
  notConnected: boolean;
};

class StopSignal extends Error {
  override name = "CopilotStop";
}

const LIMIT_RESULT = {
  erro: "limite_de_ferramentas",
  mensagem: "o turno chegou ao limite de chamadas de ferramenta; resuma o que foi feito",
};
const STOPPED_RESULT = { erro: "turno_encerrado", mensagem: "o turno foi encerrado" };
const FAILED_RESULT = { erro: "falha_interna", mensagem: "a ferramenta falhou" };

const MAX_ISSUES = 5;

function summarizeIssues(err: z.ZodError): string {
  return err.issues
    .slice(0, MAX_ISSUES)
    .map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`)
    .join("; ");
}

/**
 * Um turno do Copiloto. Sem novas tentativas (as ferramentas têm efeito) e sem reserva. Nunca
 * lança: falha do modelo vira `status: "error"`.
 *
 * Pausa: a ferramenta chama `io.pause()` (pendência criada) e o laço termina depois dela, sem
 * nova chamada ao modelo. Limite: a 41ª chamada não executa e encerra o turno.
 */
export async function runCopilot(input: RunCopilotInput): Promise<RunCopilotResult> {
  const maxCalls = input.maxToolCalls ?? COPILOT_MAX_TOOL_CALLS;
  const timeoutMs = input.timeoutMs ?? COPILOT_TURN_TIMEOUT_MS;
  const usage = { inputTokens: 0, outputTokens: 0 };
  const controller = new AbortController();
  const timeout = AbortSignal.timeout(timeoutMs);
  const outer = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const forward = () => controller.abort(outer.reason);
  if (outer.aborted) forward();
  else outer.addEventListener("abort", forward, { once: true });

  let calls = 0;
  let paused = false;
  let limited = false;
  /** Encerra o laço do provedor-agente (o AI SDK para pelo `stopWhen`). */
  const stopAgent = () => {
    if (input.provider.type === "agent" && !controller.signal.aborted) {
      controller.abort(new StopSignal());
    }
  };

  const run = async (t: CopilotRuntimeTool, raw: unknown): Promise<unknown> => {
    if (paused || limited || controller.signal.aborted) return STOPPED_RESULT;
    calls++;
    if (calls > maxCalls) {
      limited = true;
      stopAgent();
      return LIMIT_RESULT;
    }
    const parsed = t.inputSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return { erro: "argumentos_invalidos", mensagem: summarizeIssues(parsed.error) };
    }
    let out: unknown;
    try {
      out = await t.execute(parsed.data, {
        pause: () => {
          paused = true;
        },
        signal: controller.signal,
      });
    } catch {
      out = FAILED_RESULT;
    }
    if (paused) stopAgent();
    return out;
  };

  const finish = (status: RunCopilotStatus, text: string, error: string | null) => ({
    status,
    text: text.trim(),
    error,
    toolCalls: Math.min(calls, maxCalls),
    usage,
    notConnected: false,
  });

  try {
    let text: string;
    if (input.provider.type === "agent") {
      const tools: AgentTool[] = input.tools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        execute: (raw) => run(t, raw),
      }));
      try {
        const r = await input.provider.runAttempt({
          modelId: input.modelId,
          instructions: input.instructions,
          transcript: buildCopilotTranscript(input.history),
          images: [],
          tools,
          effort: null,
          maxOutputTokens: input.maxOutputTokens ?? COPILOT_MAX_OUTPUT_TOKENS,
          maxSteps: maxCalls + 1,
          signal: controller.signal,
        });
        usage.inputTokens += r.usage.inputTokens;
        usage.outputTokens += r.usage.outputTokens;
        text = r.text;
      } catch (err) {
        // Pausa e limite encerram o agente por aborto: não é falha.
        if (!(paused || limited) || outer.aborted) throw err;
        text = "";
      }
      if (text.trim()) input.onText?.(text.trim());
    } else {
      text = await sdkLoop(input, controller.signal, usage, run, () => paused || limited);
    }
    if (outer.aborted) return abortedResult(outer, text, finish);
    if (paused) return finish("paused", text, null);
    if (limited) return finish("limit", text, null);
    return finish("ok", text, null);
  } catch (err) {
    if (outer.aborted) return abortedResult(outer, "", finish);
    const result = finish("error", "", sanitizeError(err));
    result.notConnected = err instanceof SubscriptionNotConnectedError;
    return result;
  } finally {
    outer.removeEventListener("abort", forward);
  }
}

function abortedResult(
  outer: AbortSignal,
  text: string,
  finish: (s: RunCopilotStatus, t: string, e: string | null) => RunCopilotResult,
): RunCopilotResult {
  const timedOut = (outer.reason as { name?: string } | undefined)?.name === "TimeoutError";
  return timedOut ? finish("timeout", text, "tempo_esgotado") : finish("aborted", text, "parado");
}

async function sdkLoop(
  input: RunCopilotInput,
  signal: AbortSignal,
  usage: RunCopilotResult["usage"],
  run: (t: CopilotRuntimeTool, raw: unknown) => Promise<unknown>,
  stop: () => boolean,
): Promise<string> {
  const provider = input.provider as AiSdkProvider;
  const tools: ToolSet = {};
  for (const t of input.tools) {
    tools[t.name] = tool({
      description: t.description,
      inputSchema: t.inputSchema as z.ZodType<unknown>,
      execute: (raw: unknown) => run(t, raw),
    });
  }
  const maxCalls = input.maxToolCalls ?? COPILOT_MAX_TOOL_CALLS;
  const result = await generateText({
    model: provider.languageModel(input.modelId),
    instructions: input.instructions,
    messages: toCopilotMessages(input.history),
    tools,
    // Cada etapa tem ao menos uma chamada; o limite real é contado em `run`.
    stopWhen: [isStepCount(maxCalls + 1), () => stop()],
    maxOutputTokens: input.maxOutputTokens ?? COPILOT_MAX_OUTPUT_TOKENS,
    maxRetries: 0,
    abortSignal: signal,
    experimental_download: guardedDownload,
    onWarning: () => {},
    onStepEnd: (step) => {
      usage.inputTokens += step.usage.inputTokens ?? 0;
      usage.outputTokens += step.usage.outputTokens ?? 0;
      if (step.text.trim()) input.onText?.(step.text.trim());
    },
  });
  return result.text;
}

const LABEL: Record<CopilotHistoryItem["role"], string> = {
  dono: "dono",
  copiloto: "copiloto",
  sistema: "sistema",
};

/** Histórico em mensagens do AI SDK: dono/sistema → user, copiloto → assistant (juntando vizinhas). */
export function toCopilotMessages(history: CopilotHistoryItem[]): ModelMessage[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of history) {
    if (!m.text.trim()) continue;
    const role = m.role === "copiloto" ? "assistant" : "user";
    const text = m.role === "sistema" ? `[sistema] ${m.text}` : m.text;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content += `\n\n${text}`;
    else out.push({ role, content: text });
  }
  return out;
}

/**
 * Transcript dos provedores-agente: histórico rotulado e, no fim, o bloco novo (mensagens do
 * dono/sistema depois da última resposta do Copiloto).
 */
export function buildCopilotTranscript(history: CopilotHistoryItem[]): string {
  const items = history.filter((m) => m.text.trim());
  let i = items.length;
  while (i > 0 && items[i - 1]?.role !== "copiloto") i--;
  const line = (m: CopilotHistoryItem) => `[${LABEL[m.role]}] ${m.text}`;
  const old = items.slice(0, i);
  return [
    ...(old.length ? ["# Conversa anterior com o dono", old.map(line).join("\n\n"), ""] : []),
    COPILOT_NEW_HEADER,
    items.slice(i).map(line).join("\n\n"),
  ].join("\n");
}
