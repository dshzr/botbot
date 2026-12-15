import {
  buildHttpTool,
  buildMcpTool,
  type HttpToolFailure,
  isHttpToolFailure,
  listMcpTools,
  MCP_AUTH_SECRET,
  McpConnectionError,
  McpSessionPool,
  type McpToolInfo,
  type McpTransportKind,
} from "@botbot/agent";
import { decryptSecret, encryptSecret, type MasterKeys } from "@botbot/core";
import {
  type Connector,
  type ConnectorSecretInput,
  type ConnectorTool,
  ConnectorValidationError,
  type Db,
  type DbExecutor,
  type NewConnectorTool,
  scoped,
} from "@botbot/db";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { type Issue, issuesOf, notFound, UUID } from "./common.ts";

/** Corpo do teste de ferramenta devolvido ao painel: no máximo 4 KB. */
export const TEST_BODY_MAX_BYTES = 4 * 1024;
const SECRET_MARK = "[segredo]";
const MAX_SECRET_LENGTH = 8192;

const TOOL_NAME = /^[a-z0-9_]{1,48}$/;
const SECRET_NAME = /^[A-Za-z0-9_-]{1,64}$/;

const httpUrl = z
  .string()
  .trim()
  .max(4096)
  .refine((v) => {
    if (!/^https?:\/\//i.test(v)) return false;
    // Variáveis `{{x}}` viram um valor de exemplo só para conferir o formato da URL.
    try {
      new URL(v.replace(/\{\{[^}]*\}\}/g, "x"));
      return true;
    } catch {
      return false;
    }
  }, "URL inválida (precisa começar com http:// ou https://)");
const serverUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((v) => {
    try {
      const u = new URL(v);
      return u.protocol === "http:" || u.protocol === "https:";
    } catch {
      return false;
    }
  }, "URL inválida (precisa começar com http:// ou https://)");

const toolName = z.string().regex(TOOL_NAME, "nome de ferramenta deve seguir [a-z0-9_]{1,48}");
const inputSchema = z
  .record(z.string(), z.unknown())
  .refine((s) => s.type === "object", 'o JSON Schema precisa ter type "object"');
const timeoutMs = z
  .number()
  .int()
  .min(1000, "tempo limite entre 1000 e 30000 ms")
  .max(30000, "tempo limite entre 1000 e 30000 ms");
const header = z
  .object({
    name: z.string().min(1).max(128),
    value: z.string().max(8192).nullable().default(null),
    secretRef: z.string().regex(SECRET_NAME, "nome de segredo inválido").nullable().default(null),
  })
  .refine(
    (h) => (h.value === null) !== (h.secretRef === null),
    "cabeçalho precisa de valor fixo OU secretRef (só um)",
  );
const hosts = z.array(z.string().trim().toLowerCase().min(1).max(253)).max(50);
const secretValue = z.string().min(1).max(MAX_SECRET_LENGTH);
const secretsIn = z.record(z.string().regex(SECRET_NAME, "nome de segredo inválido"), secretValue);
const secretsPatch = z.record(
  z.string().regex(SECRET_NAME, "nome de segredo inválido"),
  secretValue.nullable(),
);
const authHeader = z.string().trim().min(1).max(MAX_SECRET_LENGTH);
const transport = z.enum(["streamable_http", "sse"]);

const HttpToolIn = z.object({
  id: z.string().regex(UUID).optional(),
  name: toolName,
  description: z.string().max(4000).default(""),
  inputSchema,
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
  urlTemplate: httpUrl,
  headers: z.array(header).max(50).default([]),
  bodyTemplate: z.unknown().nullable().optional(),
  timeoutMs: timeoutMs.optional(),
  enabled: z.boolean().optional(),
});
const McpToolIn = z.object({
  id: z.string().regex(UUID).optional(),
  name: z.string().min(1).max(128),
  description: z.string().max(4000).optional(),
  inputSchema: inputSchema.optional(),
  enabled: z.boolean().optional(),
  timeoutMs: timeoutMs.optional(),
});
type HttpToolIn = z.infer<typeof HttpToolIn>;
type McpToolIn = z.infer<typeof McpToolIn>;

const common = {
  name: z.string().trim().min(1, "nome obrigatório").max(100),
  description: z.string().max(2000).optional(),
};
const CreateHttp = z.object({
  kind: z.literal("http"),
  ...common,
  allowedHosts: hosts.optional(),
  secrets: secretsIn.optional(),
  tools: z.array(HttpToolIn).max(200),
});
const CreateMcp = z.object({
  kind: z.literal("mcp"),
  ...common,
  url: serverUrl,
  transport,
  authHeader: authHeader.optional(),
  tools: z.array(McpToolIn).max(200),
});
const CreateBody = z.discriminatedUnion("kind", [CreateHttp, CreateMcp]);

const PatchHttp = z.object({
  name: common.name.optional(),
  description: common.description,
  allowedHosts: hosts.optional(),
  secrets: secretsPatch.optional(),
  tools: z.array(HttpToolIn).max(200).optional(),
});
const PatchMcp = z.object({
  name: common.name.optional(),
  description: common.description,
  allowedHosts: hosts.optional(),
  url: serverUrl.optional(),
  transport: transport.optional(),
  /** Texto troca, `null` apaga, ausente mantém. */
  authHeader: authHeader.nullable().optional(),
  tools: z.array(McpToolIn).max(200).optional(),
});
const DiscoverBody = z.object({ url: serverUrl, transport, authHeader: authHeader.optional() });
const TestBody = z.object({ args: z.record(z.string(), z.unknown()).default({}) });
const ToolParams = z.object({ id: z.string().regex(UUID), toolId: z.string().regex(UUID) });

const invalid = (reply: FastifyReply, issues: Issue[]) =>
  reply.code(400).send({ error: "dados_invalidos", issues });
const repoIssues = (err: ConnectorValidationError): Issue[] =>
  err.issues.map((i) => {
    const at = i.indexOf(": ");
    return at > 0 ? { path: i.slice(0, at), message: i.slice(at + 2) } : { path: "", message: i };
  });

/** `••••` + 4 últimos (segredo com menos de 8 caracteres: só `••••`). */
export function secretPreview(value: string): string {
  return value.length >= 8 ? `••••${value.slice(-4)}` : "••••";
}
const sealed = (value: string, keys: MasterKeys): ConnectorSecretInput => ({
  encrypted: encryptSecret(value, keys),
  preview: secretPreview(value),
});

/** Hosts das URLs das ferramentas (sem os que têm variável no host). */
export function hostsFromUrls(urls: string[]): string[] {
  const out = new Set<string>();
  for (const u of urls) {
    const host = /^https?:\/\/(?:[^@/?#]*@)?([^/:?#]+)/i.exec(u)?.[1];
    if (host && !host.includes("{{")) out.add(host.toLowerCase());
  }
  return [...out];
}

function connectorView(c: Connector, toolsCount: number) {
  const cfg = c.config as { url?: unknown; transport?: unknown };
  return {
    id: c.id,
    kind: c.kind,
    name: c.name,
    description: c.description,
    allowedHosts: c.allowedHosts,
    status: c.status,
    lastError: c.lastError,
    secretsPreview: c.secrets,
    config: c.kind === "mcp" ? { url: cfg.url ?? null, transport: cfg.transport ?? null } : {},
    toolsCount,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

function toolView(t: ConnectorTool) {
  return {
    id: t.id,
    connectorId: t.connectorId,
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
    enabled: t.enabled,
    method: t.method,
    urlTemplate: t.urlTemplate,
    headers: t.headers,
    bodyTemplate: t.bodyTemplate ?? null,
    timeoutMs: t.timeoutMs,
  };
}

const httpToolRow = (t: HttpToolIn): NewConnectorTool => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  method: t.method,
  urlTemplate: t.urlTemplate,
  headers: t.headers,
  bodyTemplate: t.bodyTemplate ?? null,
  ...(t.timeoutMs !== undefined ? { timeoutMs: t.timeoutMs } : {}),
  ...(t.enabled !== undefined ? { enabled: t.enabled } : {}),
});

/** Cada `secretRef` precisa de um segredo com esse nome. */
function missingSecretRefs(tools: HttpToolIn[], names: Set<string>): Issue[] {
  const out: Issue[] = [];
  tools.forEach((t, i) => {
    t.headers.forEach((h, j) => {
      if (h.secretRef && !names.has(h.secretRef)) {
        out.push({ path: `tools.${i}.headers.${j}.secretRef`, message: "segredo não cadastrado" });
      }
    });
  });
  return out;
}

/** Nomes repetidos na lista (o repositório recusaria só depois). */
function duplicateNames(tools: { name: string }[]): Issue[] {
  const seen = new Set<string>();
  const out: Issue[] = [];
  tools.forEach((t, i) => {
    if (seen.has(t.name)) out.push({ path: `tools.${i}.name`, message: "nome repetido" });
    seen.add(t.name);
  });
  return out;
}

type McpFailure = { code: number; body: { error: string; mensagem: string } };
function mcpFailure(err: unknown): McpFailure {
  if (err instanceof McpConnectionError && err.code === "endereco_nao_permitido") {
    return { code: 422, body: { error: "endereco_nao_permitido", mensagem: err.message } };
  }
  const mensagem =
    err instanceof McpConnectionError ? err.message : "não foi possível falar com o servidor MCP";
  return { code: 422, body: { error: "falha_mcp", mensagem } };
}

/**
 * Ferramentas MCP escolhidas, com descrição e esquema vindos do servidor (a fonte de verdade);
 * nome que o servidor não tem → issue.
 */
function chooseMcpTools(chosen: McpToolIn[], listed: McpToolInfo[]) {
  const byName = new Map(listed.map((t) => [t.name, t]));
  const issues: Issue[] = [];
  const rows: (NewConnectorTool & { id?: string })[] = [];
  chosen.forEach((t, i) => {
    const found = byName.get(t.name);
    if (!found) {
      issues.push({ path: `tools.${i}.name`, message: "o servidor MCP não tem essa ferramenta" });
      return;
    }
    if (!TOOL_NAME.test(found.name)) {
      issues.push({
        path: `tools.${i}.name`,
        message: "nome de ferramenta deve seguir [a-z0-9_]{1,48}",
      });
      return;
    }
    rows.push({
      ...(t.id ? { id: t.id } : {}),
      name: found.name,
      description: found.description,
      inputSchema: found.inputSchema,
      ...(t.enabled !== undefined ? { enabled: t.enabled } : {}),
      ...(t.timeoutMs !== undefined ? { timeoutMs: t.timeoutMs } : {}),
    });
  });
  return { issues, rows };
}

/** Texto para o painel: JSON compacto, segredos trocados, no máximo 4 KB (UTF-8). */
function testBodyText(value: unknown, secrets: string[]): string {
  let text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  for (const s of secrets) if (s) text = text.split(s).join(SECRET_MARK);
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= TEST_BODY_MAX_BYTES) return text;
  // Corta sem deixar meio caractere no fim.
  return new TextDecoder().decode(bytes.subarray(0, TEST_BODY_MAX_BYTES)).replace(/�$/, "");
}

/** Partes do `Authorization` que podem ecoar: o valor inteiro e o token sem o esquema. */
const authParts = (h: string) => {
  const token = h.replace(/^\S+\s+/, "");
  return token && token !== h ? [h, token] : [h];
};

export async function connectorRoutes(
  app: FastifyInstance,
  opts: {
    db: Db;
    keys: MasterKeys;
    /** Fetch das ferramentas e do MCP (testes: endereços de teste liberados). Padrão: estrito. */
    connectorFetch?: typeof fetch;
  },
) {
  const { db, keys } = opts;
  const fetchDeps = opts.connectorFetch ? { fetch: opts.connectorFetch } : {};
  const s = (workspaceId: string) => scoped(db, workspaceId);

  const detail = async (workspaceId: string, c: Connector) => {
    const tools = await s(workspaceId).connectorTools.listFor(c.id);
    return { connector: connectorView(c, tools.length), tools: tools.map(toolView) };
  };

  /**
   * Troca a lista de ferramentas mantendo o id das que vierem com `id` (renomeia antes, depois o
   * repositório casa por nome). Tudo na transação de quem chama.
   */
  async function replaceTools(
    tx: DbExecutor,
    workspaceId: string,
    connectorId: string,
    tools: (NewConnectorTool & { id?: string })[],
  ): Promise<void> {
    const sc = scoped(tx, workspaceId);
    const current = new Map((await sc.connectorTools.listFor(connectorId)).map((t) => [t.id, t]));
    const issues: Issue[] = [];
    tools.forEach((t, i) => {
      if (t.id && !current.has(t.id)) {
        issues.push({ path: `tools.${i}.id`, message: "ferramenta não é deste conector" });
      }
    });
    if (issues.length > 0) throw new ToolIdError(issues);
    for (const t of tools) {
      const before = t.id ? current.get(t.id) : undefined;
      if (before && before.name !== t.name) {
        await sc.connectorTools.update(before.id, { name: t.name });
      }
    }
    await sc.connectorTools.replaceForConnector(
      connectorId,
      tools.map(({ id: _id, ...rest }) => rest),
    );
  }

  app.get("/api/connectors", async (request) => {
    const sc = s(request.ctx.workspaceId);
    const list = await sc.connectors.list();
    const connectors = await Promise.all(
      list.map(async (c) => connectorView(c, (await sc.connectorTools.listFor(c.id)).length)),
    );
    return { connectors };
  });

  // Antes de `/:id`: para o editor do atendente.
  app.get("/api/connectors/tools", async (request) => {
    const sc = s(request.ctx.workspaceId);
    const tools = [];
    for (const c of await sc.connectors.list()) {
      for (const t of await sc.connectorTools.listFor(c.id)) {
        tools.push({
          id: t.id,
          connectorId: c.id,
          connectorName: c.name,
          connectorKind: c.kind,
          name: t.name,
          description: t.description,
          enabled: t.enabled,
        });
      }
    }
    return { tools };
  });

  app.post("/api/connectors/mcp/discover", async (request, reply) => {
    const body = DiscoverBody.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, issuesOf(body.error));
    try {
      const tools = await listMcpTools(
        {
          url: body.data.url,
          transport: body.data.transport,
          authHeader: body.data.authHeader ?? null,
        },
        fetchDeps,
      );
      return { tools };
    } catch (err) {
      const f = mcpFailure(err);
      request.log.warn({ error: f.body.error }, "descoberta MCP falhou");
      return reply.code(f.code).send(f.body);
    }
  });

  app.post("/api/connectors", async (request, reply) => {
    const body = CreateBody.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, issuesOf(body.error));
    const workspaceId = request.ctx.workspaceId;
    const data = body.data;

    let secrets: Record<string, ConnectorSecretInput> = {};
    let rows: (NewConnectorTool & { id?: string })[];
    let allowedHosts: string[];
    let config: Record<string, unknown> = {};
    if (data.kind === "http") {
      const issues = [
        ...duplicateNames(data.tools),
        ...missingSecretRefs(data.tools, new Set(Object.keys(data.secrets ?? {}))),
      ];
      if (issues.length > 0) return invalid(reply, issues);
      secrets = Object.fromEntries(
        Object.entries(data.secrets ?? {}).map(([k, v]) => [k, sealed(v, keys)]),
      );
      rows = data.tools.map(httpToolRow);
      allowedHosts = data.allowedHosts?.length
        ? data.allowedHosts
        : hostsFromUrls(data.tools.map((t) => t.urlTemplate));
    } else {
      const dup = duplicateNames(data.tools);
      if (dup.length > 0) return invalid(reply, dup);
      // Servidor fora do ar ou endereço interno: nada é gravado.
      let listed: McpToolInfo[];
      try {
        listed = await listMcpTools(
          { url: data.url, transport: data.transport, authHeader: data.authHeader ?? null },
          fetchDeps,
        );
      } catch (err) {
        const f = mcpFailure(err);
        request.log.warn({ error: f.body.error }, "conector MCP não salvo");
        return reply.code(f.code).send(f.body);
      }
      const chosen = chooseMcpTools(data.tools, listed);
      if (chosen.issues.length > 0) return invalid(reply, chosen.issues);
      rows = chosen.rows;
      config = { url: data.url, transport: data.transport };
      allowedHosts = hostsFromUrls([data.url]);
      if (data.authHeader) secrets[MCP_AUTH_SECRET] = sealed(data.authHeader, keys);
    }

    try {
      const created = await db.transaction(async (tx) => {
        const sc = scoped(tx, workspaceId);
        const c = await sc.connectors.insert({
          kind: data.kind,
          name: data.name,
          ...(data.description !== undefined ? { description: data.description } : {}),
          allowedHosts,
          config,
          secrets,
        });
        await sc.connectorTools.replaceForConnector(c.id, rows);
        return c;
      });
      return reply.code(201).send(await detail(workspaceId, created));
    } catch (err) {
      if (err instanceof ConnectorValidationError) return invalid(reply, repoIssues(err));
      throw err;
    }
  });

  app.get("/api/connectors/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const c = await s(request.ctx.workspaceId).connectors.get(id);
    if (!c) return notFound(reply);
    return detail(request.ctx.workspaceId, c);
  });

  app.patch("/api/connectors/:id", async (request, reply) => {
    const workspaceId = request.ctx.workspaceId;
    const id = (request.params as { id: string }).id;
    const sc = s(workspaceId);
    const current = await sc.connectors.get(id);
    if (!current) return notFound(reply);

    const patch: Parameters<typeof sc.connectors.update>[1] = {};
    let rows: (NewConnectorTool & { id?: string })[] | undefined;

    if (current.kind === "http") {
      const body = PatchHttp.safeParse(request.body ?? {});
      if (!body.success) return invalid(reply, issuesOf(body.error));
      const data = body.data;
      const names = new Set(Object.keys(current.secrets));
      for (const [k, v] of Object.entries(data.secrets ?? {})) {
        if (v === null) names.delete(k);
        else names.add(k);
      }
      const tools =
        data.tools ??
        (await sc.connectorTools.listFor(id)).map((t) => ({
          name: t.name,
          headers: t.headers.map((h) => ({ ...h })),
        }));
      const issues = [
        ...(data.tools ? duplicateNames(data.tools) : []),
        ...missingSecretRefs(tools as HttpToolIn[], names),
      ];
      if (issues.length > 0) return invalid(reply, issues);
      if (data.secrets) {
        patch.secrets = Object.fromEntries(
          Object.entries(data.secrets).map(([k, v]) => [k, v === null ? null : sealed(v, keys)]),
        );
      }
      if (data.tools)
        rows = data.tools.map((t) => ({ ...httpToolRow(t), ...(t.id ? { id: t.id } : {}) }));
      if (data.allowedHosts !== undefined) {
        patch.allowedHosts = data.allowedHosts.length
          ? data.allowedHosts
          : hostsFromUrls(
              (data.tools ?? (await sc.connectorTools.listFor(id))).flatMap((t) =>
                t.urlTemplate ? [t.urlTemplate] : [],
              ),
            );
      }
      if (data.name !== undefined) patch.name = data.name;
      if (data.description !== undefined) patch.description = data.description;
    } else {
      const body = PatchMcp.safeParse(request.body ?? {});
      if (!body.success) return invalid(reply, issuesOf(body.error));
      const data = body.data;
      if (data.tools) {
        const dup = duplicateNames(data.tools);
        if (dup.length > 0) return invalid(reply, dup);
      }
      const cfg = current.config as { url: string; transport: McpTransportKind };
      const url = data.url ?? cfg.url;
      const transport = data.transport ?? cfg.transport;
      const serverChanged =
        data.url !== undefined || data.transport !== undefined || data.authHeader !== undefined;
      if (data.tools || serverChanged) {
        // Confere o servidor (e as ferramentas escolhidas) antes de gravar.
        let auth: string | null;
        if (data.authHeader !== undefined) auth = data.authHeader;
        else {
          const enc = (await sc.connectors.getSecrets(id))?.[MCP_AUTH_SECRET];
          auth = enc ? decryptSecret(enc, keys) : null;
        }
        let listed: McpToolInfo[];
        try {
          listed = await listMcpTools({ url, transport, authHeader: auth }, fetchDeps);
        } catch (err) {
          const f = mcpFailure(err);
          request.log.warn({ error: f.body.error }, "conector MCP não alterado");
          return reply.code(f.code).send(f.body);
        }
        const chosenIn: McpToolIn[] =
          data.tools ??
          (await sc.connectorTools.listFor(id)).map((t) => ({
            id: t.id,
            name: t.name,
            enabled: t.enabled,
            timeoutMs: t.timeoutMs,
          }));
        const chosen = chooseMcpTools(chosenIn, listed);
        if (chosen.issues.length > 0) return invalid(reply, chosen.issues);
        rows = chosen.rows;
      }
      if (serverChanged) {
        patch.config = { ...current.config, url, transport };
        if (data.allowedHosts === undefined) patch.allowedHosts = hostsFromUrls([url]);
      }
      if (data.authHeader !== undefined) {
        patch.secrets = {
          [MCP_AUTH_SECRET]: data.authHeader === null ? null : sealed(data.authHeader, keys),
        };
      }
      if (data.allowedHosts !== undefined) {
        patch.allowedHosts = data.allowedHosts.length ? data.allowedHosts : hostsFromUrls([url]);
      }
      if (data.name !== undefined) patch.name = data.name;
      if (data.description !== undefined) patch.description = data.description;
    }

    // Mudou o que a chamada usa: o último teste deixa de valer.
    if (rows || patch.secrets || patch.allowedHosts || patch.config) {
      patch.status = "unknown";
      patch.lastError = null;
    }
    try {
      const result = await db.transaction(async (tx) => {
        const updated = await scoped(tx, workspaceId).connectors.update(id, patch);
        if (!updated) return { missing: true as const };
        if (rows) await replaceTools(tx, workspaceId, id, rows);
        return { connector: updated };
      });
      if ("missing" in result) return notFound(reply);
      return detail(workspaceId, result.connector);
    } catch (err) {
      if (err instanceof ConnectorValidationError) return invalid(reply, repoIssues(err));
      if (err instanceof ToolIdError) return invalid(reply, err.issues);
      throw err;
    }
  });

  app.delete("/api/connectors/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    const removed = await s(request.ctx.workspaceId).connectors.remove(id);
    if (!removed) return notFound(reply);
    return reply.code(204).send();
  });

  app.post("/api/connectors/:id/tools/:toolId/test", async (request, reply) => {
    const params = ToolParams.safeParse(request.params);
    if (!params.success) return notFound(reply);
    const body = TestBody.safeParse(request.body ?? {});
    if (!body.success) return invalid(reply, issuesOf(body.error));
    const workspaceId = request.ctx.workspaceId;
    const sc = s(workspaceId);
    const connector = await sc.connectors.get(params.data.id);
    if (!connector) return notFound(reply);
    const [tool] = await sc.connectorTools.getMany([params.data.toolId]);
    if (!tool || tool.connectorId !== connector.id) return notFound(reply);

    const encrypted = (await sc.connectors.getSecrets(connector.id)) ?? {};
    let secrets: Record<string, string>;
    try {
      secrets = Object.fromEntries(
        Object.entries(encrypted).map(([k, v]) => [k, decryptSecret(v, keys)]),
      );
    } catch {
      return reply.code(409).send({ error: "segredo_ilegivel" });
    }
    const secretValues = Object.values(secrets).flatMap((v) => authParts(v));

    const started = performance.now();
    let result: unknown;
    let pool: McpSessionPool | null = null;
    try {
      if (connector.kind === "http") {
        if (!tool.method || !tool.urlTemplate) throw new Error("ferramenta HTTP incompleta");
        const bot = buildHttpTool(
          {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            method: tool.method,
            urlTemplate: tool.urlTemplate,
            headers: tool.headers,
            bodyTemplate: tool.bodyTemplate ?? null,
            timeoutMs: tool.timeoutMs,
            allowedHosts: connector.allowedHosts,
          },
          secrets,
          fetchDeps,
        );
        result = await bot.execute(body.data.args);
      } else {
        const cfg = connector.config as { url?: unknown; transport?: unknown };
        pool = new McpSessionPool(fetchDeps);
        const bot = buildMcpTool(
          {
            url: String(cfg.url ?? ""),
            transport: cfg.transport as McpTransportKind,
            authHeader: secrets[MCP_AUTH_SECRET] ?? null,
            allowedHosts: connector.allowedHosts,
            description: tool.description,
            inputSchema: tool.inputSchema,
            timeoutMs: tool.timeoutMs,
          },
          tool.name,
          { pool },
        );
        result = await bot.execute(body.data.args);
      }
    } catch {
      result = {
        erro: "falha_http",
        mensagem: "a ferramenta está mal configurada",
      } satisfies HttpToolFailure;
    } finally {
      await pool?.closeAll().catch(() => {});
    }
    const durationMs = Math.round(performance.now() - started);

    const failure = isHttpToolFailure(result) ? result : null;
    const failed = failure !== null;
    const r = result as { status?: number; body?: unknown; conteudo?: unknown };
    const error = failure
      ? {
          erro: failure.erro,
          mensagem:
            failure.erro === "dominio_nao_permitido"
              ? "domínio não permitido"
              : testBodyText(failure.mensagem, secretValues),
        }
      : null;
    const status = typeof r.status === "number" ? r.status : null;
    const payload = r.body !== undefined ? r.body : r.conteudo;
    // Argumento errado é do teste, não do conector: o status fica como está. Falha que só
    // depende do exemplo (o servidor respondeu) deixa o conector "ok"; o erro aparece só aqui.
    if (failure?.erro !== "argumentos_invalidos") {
      const broken = failure !== null && breaksConnector(connector.kind, failure);
      await sc.connectors.update(connector.id, {
        status: broken ? "error" : "ok",
        lastError: broken && error ? error.mensagem.slice(0, 2000) : null,
      });
    }
    request.log.info(
      { connectorId: connector.id, toolId: tool.id, ok: !failed, erro: error?.erro ?? null },
      "teste de ferramenta de conector",
    );
    return {
      ok: !failed,
      status,
      durationMs,
      body: testBodyText(payload, secretValues),
      error,
    };
  });
}

/**
 * Se a falha de um teste é do conector (ligação ou configuração) e não do exemplo usado.
 * Ligação: tempo esgotado, rede, domínio/endereço barrado, conexão ou handshake MCP, HTTP
 * 401/403/5xx. Do exemplo: HTTP 4xx (fora 401/403) e erro da própria ferramenta MCP.
 */
export function breaksConnector(kind: string, failure: HttpToolFailure): boolean {
  if (failure.erro === "falha_ferramenta") return false;
  // No MCP, um status HTTP vem do handshake/transporte: sempre é ligação.
  if (kind === "http" && failure.erro === "falha_http" && typeof failure.status === "number") {
    const s = failure.status;
    return s === 401 || s === 403 || s >= 500 || s < 400;
  }
  return true;
}

class ToolIdError extends Error {
  readonly issues: Issue[];
  constructor(issues: Issue[]) {
    super("ids de ferramenta inválidos");
    this.issues = issues;
  }
}
