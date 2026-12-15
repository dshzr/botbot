import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import type { BotTool } from "../turn/types.ts";
import {
  HTTP_TOOL_MAX_TEXT_CHARS,
  HTTP_TOOL_TIMEOUT_DEFAULT_MS,
  HTTP_TOOL_TIMEOUT_MAX_MS,
  HTTP_TOOL_TIMEOUT_MIN_MS,
  truncateText,
} from "./limits.ts";
import {
  checkServerUrl,
  classifyMcpError,
  McpConnectionError,
  type McpSession,
  type McpSessionPool,
  McpTimeout,
  untilAborted,
} from "./mcp-client.ts";
import {
  compileInputSchema,
  fail,
  HttpToolConfigError,
  makeRedactor,
  modelSchema,
  summarizeValidation,
} from "./shared.ts";
import type { McpToolDef, McpToolResult } from "./types.ts";

export type McpToolDeps = {
  /** Sessões do turno; a Task 4 chama `closeAll()` no fim do turno. */
  pool: McpSessionPool;
};

type ContentItem = {
  type: string;
  text?: string;
  mimeType?: string;
  uri?: string;
  resource?: { uri?: string; mimeType?: string };
};

const short = (v: unknown, max = 200) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .slice(0, max);

/** Texto para o modelo: textos concatenados; imagem, áudio e recurso viram uma descrição curta. */
export function describeMcpContent(content: unknown, structured?: unknown): string {
  const items = Array.isArray(content) ? (content as ContentItem[]) : [];
  const parts = items.map((c) => {
    switch (c.type) {
      case "text":
        return String(c.text ?? "");
      case "image":
        return `[imagem ${short(c.mimeType, 80)} omitida]`;
      case "audio":
        return `[áudio ${short(c.mimeType, 80)} omitido]`;
      case "resource":
        return `[recurso ${short(c.resource?.uri)} omitido]`;
      case "resource_link":
        return `[link de recurso ${short(c.uri)} omitido]`;
      default:
        return `[conteúdo ${short(c.type, 40)} omitido]`;
    }
  });
  if (parts.length === 0 && structured !== undefined) return JSON.stringify(structured) ?? "";
  return parts.join("\n");
}

/** Partes do `Authorization` que podem ecoar: o valor inteiro e o token sem o esquema. */
function authSecrets(authHeader: string | null): string[] {
  if (!authHeader) return [];
  const token = authHeader.replace(/^\S+\s+/, "");
  return token && token !== authHeader ? [authHeader, token] : [authHeader];
}

/**
 * Transforma uma ferramenta de servidor MCP numa `BotTool`. A sessão vem do `pool` do turno.
 * `execute` nunca lança: devolve `{ conteudo }` ou `{ erro, mensagem }` (P6-5); `isError` do
 * servidor vira `falha_ferramenta`. Estourou o tempo: aborta e encerra a sessão.
 */
export function buildMcpTool(def: McpToolDef, toolName: string, deps: McpToolDeps): BotTool {
  const validate = compileInputSchema(toolName, def.inputSchema);
  const timeoutMs = def.timeoutMs ?? HTTP_TOOL_TIMEOUT_DEFAULT_MS;
  if (
    !Number.isInteger(timeoutMs) ||
    timeoutMs < HTTP_TOOL_TIMEOUT_MIN_MS ||
    timeoutMs > HTTP_TOOL_TIMEOUT_MAX_MS
  ) {
    throw new HttpToolConfigError(`ferramenta ${toolName}: tempo limite fora de 1–30 s`);
  }
  if (def.transport !== "streamable_http" && def.transport !== "sse") {
    throw new HttpToolConfigError(`ferramenta ${toolName}: transporte MCP desconhecido`);
  }
  if (!/^https?:\/\//i.test(def.url)) {
    throw new HttpToolConfigError(
      `ferramenta ${toolName}: a URL precisa começar com http:// ou https://`,
    );
  }
  const redact = makeRedactor(authSecrets(def.authHeader));

  const call = async (args: Record<string, unknown>): Promise<McpToolResult> => {
    try {
      checkServerUrl(def);
    } catch (err) {
      const e = err as McpConnectionError;
      return fail(e.code, e.message);
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new McpTimeout()), timeoutMs);
    let session: McpSession | null = null;
    try {
      session = await untilAborted(deps.pool.acquire(def), ac.signal);
      session.state.inflight.add(ac);
      const res = await untilAborted(
        session.client.callTool({ name: toolName, arguments: args }, undefined, {
          signal: ac.signal,
          timeout: timeoutMs + 5_000,
        }),
        ac.signal,
      );
      const text = truncateText(
        redact(describeMcpContent(res.content, res.structuredContent)),
        HTTP_TOOL_MAX_TEXT_CHARS,
      );
      if (res.isError) {
        return fail("falha_ferramenta", "a ferramenta do servidor MCP informou um erro", {
          body: text,
        });
      }
      return { conteudo: text };
    } catch (err) {
      // Erro JSON-RPC do próprio servidor (ferramenta desconhecida, parâmetros...): a sessão segue boa.
      if (
        err instanceof McpError &&
        err.code !== ErrorCode.ConnectionClosed &&
        err.code !== ErrorCode.RequestTimeout &&
        !ac.signal.aborted
      ) {
        return fail("falha_ferramenta", "o servidor MCP recusou a chamada da ferramenta");
      }
      const failure = classifyMcpError(err, session?.state ?? null, ac.signal);
      // Sessão que estourou tempo ou limite fica num estado incerto: encerra (aborta a conexão
      // de verdade) e a próxima chamada abre outra.
      if (session) await deps.pool.discard(def, session).catch(() => {});
      return fail(
        failure.code,
        failure.code === "tempo_esgotado"
          ? `a ferramenta não respondeu em ${Math.round(timeoutMs / 1000)} s`
          : failure.message,
        failure.status ? { status: failure.status } : {},
      );
    } finally {
      clearTimeout(timer);
      session?.state.inflight.delete(ac);
    }
  };

  return {
    description: def.description,
    inputSchema: modelSchema(def.inputSchema),
    async execute(input: unknown): Promise<McpToolResult> {
      const args = (input ?? {}) as Record<string, unknown>;
      if (!validate(args))
        return fail("argumentos_invalidos", summarizeValidation(validate.errors));
      try {
        return await call(args);
      } catch {
        return fail("falha_http", "não foi possível falar com o servidor MCP");
      }
    },
  };
}

export { McpConnectionError };
