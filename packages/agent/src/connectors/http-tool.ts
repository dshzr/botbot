import { Ajv, type ErrorObject, type ValidateFunction } from "ajv";
import { z } from "zod";
import { createGuardedFetch, type LookupAll, UnsafeBaseUrlError } from "../providers/ssrf.ts";
import type { BotTool } from "../turn/types.ts";
import {
  HTTP_TOOL_MAX_REDIRECTS,
  HTTP_TOOL_MAX_TEXT_CHARS,
  HTTP_TOOL_TIMEOUT_DEFAULT_MS,
  HTTP_TOOL_TIMEOUT_MAX_MS,
  HTTP_TOOL_TIMEOUT_MIN_MS,
  ResponseTooLargeError,
  readLimited,
  truncateText,
} from "./limits.ts";
import {
  hostAllowed,
  renderJsonBody,
  renderUrlTemplate,
  TemplateVariableError,
} from "./template.ts";
import type { HttpToolDef, HttpToolErrorCode, HttpToolFailure, HttpToolResult } from "./types.ts";

/** Ferramenta mal configurada (esquema, tempo limite, segredo faltando): erro ao montar, nunca na conversa. */
export class HttpToolConfigError extends Error {
  override name = "HttpToolConfigError";
}

export type HttpToolDeps = {
  /** Fetch a usar; o padrão é o protegido no modo estrito. Só testes trocam. */
  fetch?: typeof fetch;
  /** DNS do fetch padrão (só testes trocam). */
  lookup?: LookupAll;
};

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const SECRET_MARK = "[segredo]";
/** Máximo de itens do erro de validação mandados ao modelo. */
const MAX_VALIDATION_ITEMS = 5;

const fail = (erro: HttpToolErrorCode, mensagem: string, extra: Partial<HttpToolFailure> = {}) =>
  ({ erro, mensagem, ...extra }) satisfies HttpToolFailure;

class TimeoutAbort extends Error {
  override name = "TimeoutAbort";
}
class TooManyRedirects extends Error {
  override name = "TooManyRedirects";
}
class HostNotAllowed extends Error {
  override name = "HostNotAllowed";
}

/** Resumo do Ajv para o modelo: caminho + regra, no máximo 5 itens, sem ecoar valores. */
function summarize(errors: ErrorObject[] | null | undefined): string {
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
function modelSchema(schema: Record<string, unknown>): z.ZodTypeAny {
  try {
    const converted = z.fromJSONSchema(schema as Parameters<typeof z.fromJSONSchema>[0]);
    if ((converted as { shape?: unknown }).shape) return converted as z.ZodTypeAny;
  } catch {
    // palavra-chave que o Zod não converte: o modelo vê um objeto livre e o Ajv valida
  }
  return z.looseObject({});
}

function findCause<T extends Error>(err: unknown, type: new (...a: never[]) => T): T | null {
  for (let e: unknown = err, i = 0; e && i < 6; e = (e as { cause?: unknown }).cause, i++) {
    if (e instanceof type) return e;
  }
  return null;
}

/**
 * Transforma uma `HttpToolDef` numa `BotTool`. Valida tudo que é configuração ao montar (lança
 * `HttpToolConfigError`); na conversa, `execute` nunca lança: devolve `{ status, body }` ou
 * `{ erro, mensagem }` curto em pt-BR. Nenhum valor de segredo sai no resultado: ecos do servidor
 * são trocados por "[segredo]".
 */
export function buildHttpTool(
  def: HttpToolDef,
  secrets: Record<string, string>,
  deps: HttpToolDeps = {},
): BotTool {
  if (def.inputSchema?.type !== "object") {
    throw new HttpToolConfigError(
      `ferramenta ${def.name}: o esquema de entrada precisa ser um objeto`,
    );
  }
  let validate: ValidateFunction;
  try {
    validate = new Ajv({ strict: false, allErrors: true, coerceTypes: false }).compile(
      def.inputSchema,
    );
  } catch {
    throw new HttpToolConfigError(`ferramenta ${def.name}: esquema de entrada inválido`);
  }
  const timeoutMs = def.timeoutMs ?? HTTP_TOOL_TIMEOUT_DEFAULT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < HTTP_TOOL_TIMEOUT_MIN_MS ||
    timeoutMs > HTTP_TOOL_TIMEOUT_MAX_MS
  ) {
    throw new HttpToolConfigError(`ferramenta ${def.name}: tempo limite fora de 1–30 s`);
  }
  if (!/^https?:\/\//i.test(def.urlTemplate)) {
    throw new HttpToolConfigError(
      `ferramenta ${def.name}: a URL precisa começar com http:// ou https://`,
    );
  }
  const fixedHeaders: [string, string][] = [];
  const secretHeaders: [string, string][] = [];
  for (const h of def.headers) {
    if (h.secretRef) {
      const value = secrets[h.secretRef];
      if (!value) {
        // Só o nome do segredo, nunca valor.
        throw new HttpToolConfigError(`ferramenta ${def.name}: segredo ausente: ${h.secretRef}`);
      }
      secretHeaders.push([h.name, value]);
    } else if (h.value !== null) {
      fixedHeaders.push([h.name, h.value]);
    }
  }
  const secretValues = secretHeaders.map(([, v]) => v).filter((v) => v.length > 0);
  const redact = (text: string): string => {
    let out = text;
    for (const s of secretValues) {
      for (const form of [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s)]) {
        if (form) out = out.split(form).join(SECRET_MARK);
      }
    }
    return out;
  };
  const doFetch =
    deps.fetch ??
    createGuardedFetch({ allowPrivate: false, ...(deps.lookup ? { lookup: deps.lookup } : {}) });

  const call = async (args: Record<string, unknown>): Promise<HttpToolResult> => {
    let current: URL;
    let body: string | null = null;
    try {
      current = new URL(renderUrlTemplate(def.urlTemplate, args));
      if (def.bodyTemplate !== null && def.bodyTemplate !== undefined && def.method !== "GET") {
        body = renderJsonBody(def.bodyTemplate, args);
      }
    } catch (err) {
      if (err instanceof TemplateVariableError) {
        return fail("argumentos_invalidos", `falta o argumento ${err.variable.slice(0, 48)}`);
      }
      return fail("argumentos_invalidos", "a URL montada com os argumentos é inválida");
    }
    if (current.protocol !== "http:" && current.protocol !== "https:") {
      return fail("argumentos_invalidos", "a URL montada não é http nem https");
    }
    if (!hostAllowed(current.hostname, def.allowedHosts)) {
      return fail(
        "dominio_nao_permitido",
        "o endereço não está na lista de domínios permitidos do conector",
      );
    }

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new TimeoutAbort()), timeoutMs);
    try {
      let method: string = def.method;
      const origin = current.origin;
      let res: Response;
      for (let hop = 0; ; hop++) {
        const headers = new Headers(fixedHeaders);
        // Segredo só vai para a mesma origem da URL configurada.
        if (current.origin === origin) for (const [k, v] of secretHeaders) headers.set(k, v);
        if (body !== null && !headers.has("content-type"))
          headers.set("content-type", "application/json");
        res = await doFetch(current, {
          method,
          headers,
          ...(body !== null ? { body } : {}),
          signal: ac.signal,
          redirect: "manual",
        });
        const location = res.headers.get("location");
        if (!REDIRECTS.has(res.status) || !location) break;
        await res.body?.cancel().catch(() => {});
        if (hop >= HTTP_TOOL_MAX_REDIRECTS) throw new TooManyRedirects();
        const next = new URL(location, current);
        if (
          (next.protocol !== "http:" && next.protocol !== "https:") ||
          !hostAllowed(next.hostname, def.allowedHosts)
        ) {
          throw new HostNotAllowed();
        }
        if (
          res.status === 303 ||
          ((res.status === 301 || res.status === 302) && method !== "GET" && method !== "HEAD")
        ) {
          method = "GET";
          body = null;
        }
        current = next;
      }
      const bytes = await readLimited(res.body);
      const text = redact(new TextDecoder().decode(bytes));
      const isJson = /\bjson\b/i.test(res.headers.get("content-type") ?? "");
      let parsed: unknown = text;
      if (isJson) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      const serialized = typeof parsed === "string" ? parsed : JSON.stringify(parsed);
      const out = serialized.length > HTTP_TOOL_MAX_TEXT_CHARS ? truncateText(serialized) : parsed;
      if (res.status >= 400) {
        return fail("falha_http", `a API respondeu com status ${res.status}`, {
          status: res.status,
          body: out,
        });
      }
      return { status: res.status, body: out };
    } catch (err) {
      if (ac.signal.aborted && ac.signal.reason instanceof TimeoutAbort) {
        return fail("tempo_esgotado", `a API não respondeu em ${Math.round(timeoutMs / 1000)} s`);
      }
      if (findCause(err, UnsafeBaseUrlError)) {
        return fail(
          "endereco_nao_permitido",
          "o endereço aponta para uma rede interna ou não permitida",
        );
      }
      if (findCause(err, ResponseTooLargeError)) {
        return fail("resposta_grande_demais", "a resposta passou de 256 KB");
      }
      if (err instanceof HostNotAllowed) {
        return fail("dominio_nao_permitido", "a API redirecionou para um domínio não permitido");
      }
      if (err instanceof TooManyRedirects) {
        return fail("falha_http", "a API redirecionou vezes demais");
      }
      return fail("falha_http", "não foi possível falar com a API");
    } finally {
      clearTimeout(timer);
    }
  };

  return {
    description: def.description,
    inputSchema: modelSchema(def.inputSchema),
    async execute(input: unknown): Promise<HttpToolResult> {
      const args = (input ?? {}) as Record<string, unknown>;
      if (!validate(args)) return fail("argumentos_invalidos", summarize(validate.errors));
      try {
        return await call(args);
      } catch {
        return fail("falha_http", "não foi possível falar com a API");
      }
    },
  };
}
