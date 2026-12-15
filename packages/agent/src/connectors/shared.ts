import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { z } from "zod";
import type { ConnectorToolErrorCode, HttpToolFailure } from "./types.ts";

/** Ferramenta mal configurada (esquema, tempo limite, segredo faltando): erro ao montar, nunca na conversa. */
export class HttpToolConfigError extends Error {
  override name = "HttpToolConfigError";
}

export const SECRET_MARK = "[segredo]";
/** Máximo de itens do erro de validação mandados ao modelo. */
const MAX_VALIDATION_ITEMS = 5;

export const fail = (
  erro: ConnectorToolErrorCode,
  mensagem: string,
  extra: Partial<HttpToolFailure> = {},
): HttpToolFailure => ({ erro, mensagem, ...extra });

/** Compila o JSON Schema dos argumentos uma vez (Ajv 8, `strict: false`, sem coerção). */
export function compileInputSchema(
  toolName: string,
  schema: Record<string, unknown>,
): ValidateFunction {
  if (schema?.type !== "object") {
    throw new HttpToolConfigError(
      `ferramenta ${toolName}: o esquema de entrada precisa ser um objeto`,
    );
  }
  try {
    return new Ajv({ strict: false, allErrors: true, coerceTypes: false }).compile(schema);
  } catch {
    throw new HttpToolConfigError(`ferramenta ${toolName}: esquema de entrada inválido`);
  }
}

/** Resumo do Ajv para o modelo: caminho + regra, no máximo 5 itens, sem ecoar valores. */
export function summarizeValidation(errors: ErrorObject[] | null | undefined): string {
  const items = (errors ?? []).slice(0, MAX_VALIDATION_ITEMS).map((e) => {
    const extra =
      e.keyword === "additionalProperties"
        ? ` (${String((e.params as { additionalProperty?: string }).additionalProperty).slice(0, 48)})`
        : e.keyword === "required"
          ? ` (${String((e.params as { missingProperty?: string }).missingProperty).slice(0, 48)})`
          : "";
    return `${e.instancePath || "(raiz)"}: ${(e.message ?? "inválido").slice(0, 120)}${extra}`;
  });
  return items.join("; ") || "argumentos inválidos";
}

/** Esquema Zod que o modelo enxerga (a validação de verdade é a do Ajv, dentro do `execute`). */
export function modelSchema(schema: Record<string, unknown>): z.ZodTypeAny {
  try {
    const converted = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    if ((converted as { shape?: unknown }).shape) return converted as z.ZodTypeAny;
  } catch {
    // palavra-chave que o Zod não converte: o modelo vê um objeto livre e o Ajv valida
  }
  return z.looseObject({});
}

export function findCause<T extends Error>(err: unknown, type: new (...a: never[]) => T): T | null {
  for (let e: unknown = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof type) return e;
  }
  return null;
}

/**
 * Troca cada segredo por "[segredo]" no texto, nas formas puras, escapadas em JSON e codificadas
 * em URI (ecos do servidor).
 */
export function makeRedactor(secrets: readonly string[]): (text: string) => string {
  const forms = new Set<string>();
  for (const s of secrets) {
    if (!s) continue;
    for (const f of [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)]) if (f) forms.add(f);
  }
  // Formas maiores primeiro: "Bearer xyz" antes de "xyz".
  const ordered = [...forms].sort((a, b) => b.length - a.length);
  return (text: string) => {
    let out = text;
    for (const f of ordered) out = out.split(f).join(SECRET_MARK);
    return out;
  };
}
