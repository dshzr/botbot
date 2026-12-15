import type { RunStep } from "@botbot/db";
import { redactSecret } from "../providers/http.ts";
import { scrubSecrets } from "./run-turn.ts";
import type { TurnStep } from "./types.ts";

/** No máximo tantos passos por execução gravada (ruling R-AF). */
export const MAX_STORED_STEPS = 50;
/** Entrada, saída e erro de cada passo gravado: até tantos caracteres, depois `[cortado]`. */
export const MAX_STEP_CHARS = 2000;
const CUT = "[cortado]";
const MASK = "••••";
const MAX_NAME_CHARS = 100;
const MAX_DEPTH = 8;

/** Campo que nunca vai para o registro: cabeçalhos, credenciais e afins (comparação sem caixa). */
const SENSITIVE_KEY =
  /^(headers?|authorization|proxy-authorization|cookies?|set-cookie|x-api-key|api[-_]?keys?|access[-_]?token|refresh[-_]?token|id[-_]?token|tokens?|secrets?|client[-_]?secret|passwords?|passwd|senhas?|credentials?|private[-_]?key|keys?)$/i;

/** Troca o valor de chaves sensíveis por `••••`, em qualquer profundidade (ciclo vira texto). */
function maskKeys(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return "[ciclo]";
  if (depth >= MAX_DEPTH) return "[…]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((v) => maskKeys(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEY.test(k) ? MASK : maskKeys(v, depth + 1, seen);
  }
  return out;
}

function toText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(maskKeys(value)) ?? String(value);
  } catch {
    return String(value);
  }
}

/** Texto seguro: segredos conhecidos e padrões de credencial fora, depois o corte. */
function clean(value: unknown, secrets: readonly (string | null | undefined)[]): string | null {
  const text = toText(value);
  if (text === null) return null;
  const safe = scrubSecrets(secrets.reduce<string>((t, s) => redactSecret(t, s), text));
  return safe.length > MAX_STEP_CHARS ? `${safe.slice(0, MAX_STEP_CHARS)}${CUT}` : safe;
}

/**
 * Passos do `runTurn` prontos para `agent_runs.steps` (ruling R-AF): no máximo 50, entrada, saída
 * e erro em texto, sem cabeçalhos, credenciais nem os segredos dados, cortados em 2000 caracteres.
 */
export function sanitizeSteps(
  steps: readonly TurnStep[],
  secrets: readonly (string | null | undefined)[],
): RunStep[] {
  return steps.slice(0, MAX_STORED_STEPS).map((st) => ({
    type: "tool_call",
    name: String(st.name).slice(0, MAX_NAME_CHARS),
    input: clean(st.input, secrets),
    output: clean(st.output, secrets),
    error: clean(st.error, secrets),
    ms: Math.max(0, Math.round(st.ms)),
    ...(st.reused ? { reused: true } : {}),
  }));
}
