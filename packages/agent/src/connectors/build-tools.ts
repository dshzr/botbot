import { decryptSecret, type MasterKeys } from "@botbot/core";
import { type ConnectorTool, type DbExecutor, scoped } from "@botbot/db";
import type { LookupAll } from "../providers/ssrf.ts";
import { CLOSE_TOOL, HANDOFF_TOOL } from "../turn/builtin-tools.ts";
import type { BotTool } from "../turn/types.ts";
import { buildHttpTool } from "./http-tool.ts";
import { McpSessionPool } from "./mcp-client.ts";
import { buildMcpTool } from "./mcp-tool.ts";
import type { HttpToolDef, McpTransportKind } from "./types.ts";

/** Nome do segredo do conector MCP que vira o cabeçalho `Authorization` inteiro. */
export const MCP_AUTH_SECRET = "authorization";
/** Tamanho máximo do nome que o modelo vê (limite comum dos provedores: 64). */
export const MAX_EXPOSED_TOOL_NAME = 64;
const MAX_CONNECTOR_SLUG = 24;
/** Base do nome antes do sufixo de colisão (`_2`, `_3`…). */
const MAX_BASE_NAME = MAX_EXPOSED_TOOL_NAME - 4;

export type ConnectorToolsDeps = {
  db: DbExecutor;
  workspaceId: string;
  masterKeys: MasterKeys;
  /**
   * Sessões MCP do turno; quem chama fecha com `closeAll()` no fim. Ausente: um pool próprio,
   * fechado por `closeConnectorTools`.
   */
  mcpPool?: McpSessionPool;
  /** Só testes: fetch das ferramentas (o padrão é o protegido no modo estrito). */
  fetch?: typeof fetch;
  /** Só testes: DNS do fetch padrão. */
  lookup?: LookupAll;
  /** Nomes já usados no turno (nativas, FAQ): nunca repetidos. */
  reservedNames?: readonly string[];
  log?: { warn(obj: object, msg: string): void };
};

const secretsOf = new WeakMap<BotTool, readonly string[]>();
const ownPools = new WeakMap<BotTool, McpSessionPool>();

/** Valores decifrados das ferramentas (para tirar de passos e erros gravados). */
export function connectorToolSecrets(tools: Record<string, BotTool>): string[] {
  return [...new Set(Object.values(tools).flatMap((t) => secretsOf.get(t) ?? []))];
}

/** Fecha os pools MCP criados aqui (quando `mcpPool` não veio). Idempotente. */
export async function closeConnectorTools(tools: Record<string, BotTool>): Promise<void> {
  const pools = new Set(Object.values(tools).flatMap((t) => ownPools.get(t) ?? []));
  await Promise.allSettled([...pools].map((p) => p.closeAll()));
}

/** Parte do nome em `[a-z0-9_]`: sem acentos, minúsculas, o resto vira `_`. */
export function toolSlug(text: string, max: number): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, max)
    .replace(/_+$/, "");
}

/** `<conector>__<ferramenta>` normalizado; colisão → `_2`, `_3`… na ordem de `id`. */
function exposedName(connectorName: string, toolName: string, taken: Set<string>): string {
  const slug = toolSlug(connectorName, MAX_CONNECTOR_SLUG) || "conector";
  const base = `${slug}__${toolSlug(toolName, 48) || "ferramenta"}`.slice(0, MAX_BASE_NAME);
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Partes do `Authorization` que podem ecoar: o valor inteiro e o token sem o esquema. */
function authParts(header: string): string[] {
  const token = header.replace(/^\S+\s+/, "");
  return token && token !== header ? [header, token] : [header];
}

/**
 * Ferramentas dos conectores escolhidas no atendente (`config.tools.connectorToolIds`) prontas
 * para o `runTurn`. Ficam de fora: ids de outro workspace ou inexistentes, ferramentas
 * desabilitadas, de conector com status `error` e as mal configuradas. Os segredos são
 * decifrados só aqui e nunca saem nos resultados (cada ferramenta já troca ecos por
 * "[segredo]"; `connectorToolSecrets` devolve os valores para o saneamento dos passos).
 */
export async function buildConnectorTools(
  deps: ConnectorToolsDeps,
  toolIds: readonly string[],
): Promise<Record<string, BotTool>> {
  const out: Record<string, BotTool> = {};
  if (toolIds.length === 0) return out;
  const s = scoped(deps.db, deps.workspaceId);
  const rows = (await s.connectorTools.getMany([...toolIds]))
    .filter((t) => t.enabled)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (rows.length === 0) return out;

  const taken = new Set<string>([HANDOFF_TOOL, CLOSE_TOOL, ...(deps.reservedNames ?? [])]);
  const byConnector = new Map<string, ConnectorTool[]>();
  for (const row of rows) {
    const list = byConnector.get(row.connectorId) ?? [];
    list.push(row);
    byConnector.set(row.connectorId, list);
  }
  const warn = (connectorId: string, reason: string, toolId?: string) =>
    deps.log?.warn(
      { connectorId, ...(toolId ? { toolId } : {}), reason },
      "ferramenta de conector fora do turno",
    );

  let ownPool: McpSessionPool | null = null;
  const poolFor = () => {
    if (deps.mcpPool) return deps.mcpPool;
    ownPool ??= new McpSessionPool({
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.lookup ? { lookup: deps.lookup } : {}),
    });
    return ownPool;
  };
  const toolDeps = {
    ...(deps.fetch ? { fetch: deps.fetch } : {}),
    ...(deps.lookup ? { lookup: deps.lookup } : {}),
  };

  // Ordem estável: conectores e ferramentas por id (os sufixos de colisão não mudam entre turnos).
  for (const [connectorId, tools] of [...byConnector].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const connector = await s.connectors.get(connectorId);
    if (!connector) continue;
    if (connector.status === "error") {
      warn(connectorId, "conector_com_erro");
      continue;
    }
    let secrets: Record<string, string>;
    try {
      const encrypted = (await s.connectors.getSecrets(connectorId)) ?? {};
      secrets = Object.fromEntries(
        Object.entries(encrypted).map(([k, v]) => [k, decryptSecret(v, deps.masterKeys)]),
      );
    } catch {
      warn(connectorId, "segredo_ilegivel");
      continue;
    }
    for (const row of tools) {
      const name = exposedName(connector.name, row.name, taken);
      let bot: BotTool;
      let used: string[];
      try {
        if (connector.kind === "http") {
          if (!row.method || !row.urlTemplate) throw new Error("ferramenta HTTP incompleta");
          const def: HttpToolDef = {
            name: row.name,
            description: row.description,
            inputSchema: row.inputSchema,
            method: row.method,
            urlTemplate: row.urlTemplate,
            headers: row.headers,
            bodyTemplate: row.bodyTemplate ?? null,
            timeoutMs: row.timeoutMs,
            allowedHosts: connector.allowedHosts,
          };
          bot = {
            ...buildHttpTool(def, secrets, toolDeps),
            reuseOnRetry: row.method !== "GET",
            timeoutMs: row.timeoutMs,
          };
          used = row.headers.flatMap((h) =>
            h.secretRef && secrets[h.secretRef] ? [secrets[h.secretRef] as string] : [],
          );
        } else {
          const cfg = connector.config as { url?: unknown; transport?: unknown };
          const authHeader = secrets[MCP_AUTH_SECRET] ?? null;
          const pool = poolFor();
          bot = {
            ...buildMcpTool(
              {
                url: String(cfg.url ?? ""),
                transport: cfg.transport as McpTransportKind,
                authHeader,
                allowedHosts: connector.allowedHosts,
                description: row.description,
                inputSchema: row.inputSchema,
                timeoutMs: row.timeoutMs,
              },
              row.name,
              { pool },
            ),
            reuseOnRetry: true,
            timeoutMs: row.timeoutMs,
          };
          used = authHeader ? authParts(authHeader) : [];
          if (pool === ownPool) ownPools.set(bot, pool);
        }
      } catch {
        warn(connectorId, "ferramenta_mal_configurada", row.id);
        continue;
      }
      taken.add(name);
      secretsOf.set(bot, used);
      out[name] = bot;
    }
  }
  return out;
}
