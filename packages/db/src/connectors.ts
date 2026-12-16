import { and, asc, eq, inArray, notInArray, type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { DbExecutor } from "./client.ts";
import {
  CONNECTOR_HTTP_METHODS,
  CONNECTOR_KINDS,
  CONNECTOR_STATUSES,
  CONNECTOR_TOOL_NAME_RE,
  CONNECTOR_TOOL_TIMEOUT_DEFAULT_MS,
  CONNECTOR_TOOL_TIMEOUT_MAX_MS,
  CONNECTOR_TOOL_TIMEOUT_MIN_MS,
  type ConnectorKind,
  type ConnectorToolHeader,
  connectorOauthClients,
  connectorOauthStates,
  connectors,
  connectorTools,
} from "./schema/connectors.ts";

/** Já existe um conector desta entrada do catálogo no workspace (P10-4: 409 `ja_conectado`). */
export class ConnectorCatalogConflictError extends Error {
  override name = "ConnectorCatalogConflictError";
  readonly code = "ja_conectado";
  constructor() {
    super("este serviço do catálogo já está conectado");
  }
}

/** Entrada recusada pelo repositório (nome de ferramenta, URL, cabeçalho, segredo...). */
export class ConnectorValidationError extends Error {
  override name = "ConnectorValidationError";
  readonly code = "conector_invalido";
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`dados do conector inválidos: ${issues.join("; ")}`);
    this.issues = issues;
  }
}

const isUniqueViolation = (err: unknown): boolean => {
  const code = (e: unknown) => (e as { code?: unknown } | null)?.code;
  return code(err) === "23505" || code((err as { cause?: unknown } | null)?.cause) === "23505";
};

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  // Só caminho e mensagem: o valor recebido nunca entra no erro (pode ser segredo).
  throw new ConnectorValidationError(
    result.error.issues.map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`),
  );
}

const MAX_TOOLS_PER_CONNECTOR = 200;
const SECRET_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Formato do `encryptSecret` do `@botbot/core`: `v1.<chave>.<iv>.<tag>.<dados>`. */
const ENCRYPTED_RE = /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/;
/** Prévia: `••••` sozinho (segredo curto) ou com os 4 últimos caracteres. */
const PREVIEW_RE = /^••••.{0,4}$/u;
const HOST_RE =
  /^(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
/** Token de nome de cabeçalho (RFC 9110). */
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

const httpUrl = (max: number) =>
  z
    .string()
    .max(max)
    .refine((v) => /^https?:\/\//i.test(v), "precisa começar com http:// ou https://");

/** Segredo já cifrado por quem chama (`encryptSecret`) e a prévia calculada do valor puro. */
const secretInput = z.object({
  encrypted: z.string().regex(ENCRYPTED_RE, "precisa vir cifrado com encryptSecret"),
  preview: z.string().regex(PREVIEW_RE, "a prévia é •••• mais no máximo 4 caracteres"),
});
export type ConnectorSecretInput = z.infer<typeof secretInput>;

const secretName = z.string().regex(SECRET_NAME_RE, "nome de segredo inválido");
const secretsMap = z
  .record(secretName, secretInput)
  .refine((m) => Object.keys(m).length <= 32, "no máximo 32 segredos");
const secretsPatch = z
  .record(secretName, secretInput.nullable())
  .refine((m) => Object.keys(m).length <= 32, "no máximo 32 segredos");

const allowedHosts = z
  .array(
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(HOST_RE, "host inválido (use exemplo.com ou *.exemplo.com, sem esquema nem caminho)"),
  )
  .max(50);

const jsonObject = z.record(z.string(), z.unknown());
const mcpConfig = z.looseObject({
  url: httpUrl(2048),
  transport: z.enum(["streamable_http", "sse"]),
});

const connectorBase = {
  name: z.string().trim().min(1, "nome obrigatório").max(100),
  description: z.string().max(2000).optional(),
  allowedHosts: allowedHosts.optional(),
  config: jsonObject.optional(),
  status: z.enum(CONNECTOR_STATUSES).optional(),
  lastError: z.string().max(2000).nullable().optional(),
};
const catalogId = z.string().regex(/^[a-z0-9_-]{1,64}$/, "id de catálogo inválido");

const newConnectorSchema = z
  .object({
    kind: z.enum(CONNECTOR_KINDS),
    ...connectorBase,
    catalogId: catalogId.nullable().optional(),
    secrets: secretsMap.optional(),
  })
  .superRefine((v, ctx) => checkConfig(v.kind, v.config, ctx));

const connectorPatchSchema = z.object({
  name: connectorBase.name.optional(),
  description: connectorBase.description,
  allowedHosts: connectorBase.allowedHosts,
  config: connectorBase.config,
  status: connectorBase.status,
  lastError: connectorBase.lastError,
  secrets: secretsPatch.optional(),
});

function checkConfig(
  kind: ConnectorKind,
  config: Record<string, unknown> | undefined,
  ctx: z.RefinementCtx,
): void {
  if (kind !== "mcp") return;
  const r = mcpConfig.safeParse(config ?? {});
  if (!r.success) {
    for (const issue of r.error.issues) {
      ctx.addIssue({ code: "custom", path: ["config", ...issue.path], message: issue.message });
    }
  }
}

export type NewConnector = {
  kind: ConnectorKind;
  name: string;
  description?: string;
  allowedHosts?: string[];
  config?: Record<string, unknown>;
  status?: (typeof CONNECTOR_STATUSES)[number];
  lastError?: string | null;
  catalogId?: string | null;
  secrets?: Record<string, ConnectorSecretInput>;
};
/** `secrets`: valor novo troca, `null` remove, ausente mantém. O `kind` não muda. */
export type ConnectorPatch = Partial<Omit<NewConnector, "kind" | "secrets" | "catalogId">> & {
  secrets?: Record<string, ConnectorSecretInput | null>;
};

const toolName = z
  .string()
  .regex(CONNECTOR_TOOL_NAME_RE, "nome de ferramenta deve seguir [a-z0-9_]{1,48}");
const header = z
  .object({
    name: z.string().regex(HEADER_NAME_RE, "nome de cabeçalho inválido"),
    value: z.string().max(8192).nullable(),
    secretRef: secretName.nullable(),
  })
  .refine(
    (h) => (h.value === null) !== (h.secretRef === null),
    "cabeçalho precisa de valor fixo OU secretRef (só um)",
  );
const inputSchema = jsonObject.refine(
  (s) => s.type === "object",
  'o JSON Schema precisa ter type "object"',
);
const timeoutMs = z
  .number()
  .int()
  .min(CONNECTOR_TOOL_TIMEOUT_MIN_MS)
  .max(CONNECTOR_TOOL_TIMEOUT_MAX_MS);

const toolCommon = {
  name: toolName,
  description: z.string().max(4000).default(""),
  inputSchema,
  enabled: z.boolean().optional(),
  timeoutMs: timeoutMs.default(CONNECTOR_TOOL_TIMEOUT_DEFAULT_MS),
};

const httpToolSchema = z.object({
  ...toolCommon,
  method: z.enum(CONNECTOR_HTTP_METHODS),
  urlTemplate: httpUrl(4096),
  headers: z.array(header).max(50).default([]),
  bodyTemplate: z.unknown().nullable().default(null),
});

const mcpToolSchema = z.object({
  ...toolCommon,
  method: z.null().optional(),
  urlTemplate: z.null().optional(),
  headers: z.array(z.never()).max(0, "ferramenta de MCP não tem cabeçalhos").optional(),
  bodyTemplate: z.null().optional(),
});

const toolSchemaFor = (kind: ConnectorKind) => (kind === "http" ? httpToolSchema : mcpToolSchema);

const toolListFor = (kind: ConnectorKind) =>
  z
    .array(toolSchemaFor(kind) as z.ZodType<z.infer<typeof httpToolSchema>>)
    .max(MAX_TOOLS_PER_CONNECTOR)
    .superRefine((tools, ctx) => {
      const seen = new Set<string>();
      tools.forEach((t, i) => {
        if (seen.has(t.name)) {
          ctx.addIssue({ code: "custom", path: [i, "name"], message: "nome repetido" });
        }
        seen.add(t.name);
      });
    });

export type NewConnectorTool = {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  /** Ausente: mantém o valor atual (nova ferramenta: `true`). */
  enabled?: boolean;
  method?: (typeof CONNECTOR_HTTP_METHODS)[number] | null;
  urlTemplate?: string | null;
  headers?: ConnectorToolHeader[];
  bodyTemplate?: unknown;
  timeoutMs?: number;
};
export type ConnectorToolPatch = Partial<NewConnectorTool>;

type ConnectorRow = typeof connectors.$inferSelect;
/** O que sai do repositório: sem `secretsEncrypted`; `secrets` é nome → prévia. */
export type Connector = Omit<ConnectorRow, "secretsEncrypted" | "secretsPreview"> & {
  secrets: Record<string, string>;
};
export type ConnectorTool = typeof connectorTools.$inferSelect;

const publicColumns = {
  id: connectors.id,
  workspaceId: connectors.workspaceId,
  kind: connectors.kind,
  name: connectors.name,
  description: connectors.description,
  allowedHosts: connectors.allowedHosts,
  config: connectors.config,
  secrets: connectors.secretsPreview,
  status: connectors.status,
  lastError: connectors.lastError,
  catalogId: connectors.catalogId,
  createdAt: connectors.createdAt,
  updatedAt: connectors.updatedAt,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function splitSecrets(secrets: Record<string, ConnectorSecretInput>) {
  const encrypted: Record<string, string> = {};
  const preview: Record<string, string> = {};
  for (const [name, s] of Object.entries(secrets)) {
    encrypted[name] = s.encrypted;
    preview[name] = s.preview;
  }
  return { encrypted, preview };
}

/** `(col || set) - remove1 - remove2...`, numa expressão só (atômico no UPDATE). */
function mergeJson(col: PgColumn, set: object, remove: string[]) {
  let expr: SQL = sql`(${col} || ${JSON.stringify(set)}::jsonb)`;
  for (const key of remove) expr = sql`(${expr} - ${key}::text)`;
  return expr;
}

/** Repositórios de `connectors` e `connector_tools`, sempre filtrados pelo workspace. */
export function connectorRepos(db: DbExecutor, workspaceId: string) {
  const ownConnector = eq(connectors.workspaceId, workspaceId);

  const getConnector = async (id: string): Promise<Connector | null> => {
    if (!UUID_RE.test(id)) return null;
    const [row] = await db
      .select(publicColumns)
      .from(connectors)
      .where(and(eq(connectors.id, id), ownConnector));
    return row ?? null;
  };

  const listFor = (exec: DbExecutor, connectorId: string) =>
    exec
      .select()
      .from(connectorTools)
      .where(
        and(
          eq(connectorTools.connectorId, connectorId),
          eq(connectorTools.workspaceId, workspaceId),
        ),
      )
      .orderBy(asc(connectorTools.name));

  return {
    connectors: {
      list: (): Promise<Connector[]> =>
        db
          .select(publicColumns)
          .from(connectors)
          .where(ownConnector)
          .orderBy(asc(connectors.name), asc(connectors.createdAt)),
      get: getConnector,
      insert: async (input: NewConnector): Promise<Connector> => {
        const v = parse(newConnectorSchema, input);
        const { encrypted, preview } = splitSecrets(v.secrets ?? {});
        const [row] = await db
          .insert(connectors)
          .values({
            workspaceId,
            kind: v.kind,
            name: v.name,
            description: v.description ?? "",
            allowedHosts: v.allowedHosts ?? [],
            config: v.config ?? {},
            secretsEncrypted: encrypted,
            secretsPreview: preview,
            status: v.status ?? "unknown",
            lastError: v.lastError ?? null,
            catalogId: v.catalogId ?? null,
          })
          .returning(publicColumns)
          .catch((err: unknown) => {
            if (isUniqueViolation(err)) throw new ConnectorCatalogConflictError();
            throw err;
          });
        if (!row) throw new Error("falha ao inserir conector");
        return row;
      },
      update: async (id: string, patch: ConnectorPatch): Promise<Connector | null> => {
        const v = parse(connectorPatchSchema, patch);
        if (!UUID_RE.test(id)) return null;
        if (v.config !== undefined) {
          const current = await getConnector(id);
          if (!current) return null;
          const ctxIssues: string[] = [];
          if (current.kind === "mcp") {
            const r = mcpConfig.safeParse(v.config);
            if (!r.success) {
              for (const i of r.error.issues)
                ctxIssues.push(`config.${i.path.join(".")}: ${i.message}`);
            }
          }
          if (ctxIssues.length > 0) throw new ConnectorValidationError(ctxIssues);
        }
        const set: Record<string, unknown> = {
          updatedAt: new Date(),
        };
        if (v.name !== undefined) set.name = v.name;
        if (v.description !== undefined) set.description = v.description;
        if (v.allowedHosts !== undefined) set.allowedHosts = v.allowedHosts;
        if (v.config !== undefined) set.config = v.config;
        if (v.status !== undefined) set.status = v.status;
        if (v.lastError !== undefined) set.lastError = v.lastError;
        if (v.secrets !== undefined) {
          const put: Record<string, ConnectorSecretInput> = {};
          const remove: string[] = [];
          for (const [name, s] of Object.entries(v.secrets)) {
            if (s === null) remove.push(name);
            else put[name] = s;
          }
          const { encrypted, preview } = splitSecrets(put);
          set.secretsEncrypted = mergeJson(connectors.secretsEncrypted, encrypted, remove);
          set.secretsPreview = mergeJson(connectors.secretsPreview, preview, remove);
        }
        const [row] = await db
          .update(connectors)
          .set(set)
          .where(and(eq(connectors.id, id), ownConnector))
          .returning(publicColumns);
        return row ?? null;
      },
      /** Conector desta entrada do catálogo, se houver. */
      getByCatalog: async (id: string): Promise<Connector | null> => {
        const [row] = await db
          .select(publicColumns)
          .from(connectors)
          .where(and(eq(connectors.catalogId, id), ownConnector));
        return row ?? null;
      },
      /**
       * Trava a linha até o fim da transação de quem chama (`FOR UPDATE`): só um refresh de token
       * por vez (P10-2). Fora de transação não trava nada. `false` se o conector não existe.
       */
      lock: async (id: string): Promise<boolean> => {
        if (!UUID_RE.test(id)) return false;
        const rows = await db
          .select({ id: connectors.id })
          .from(connectors)
          .where(and(eq(connectors.id, id), ownConnector))
          .for("update");
        return rows.length > 0;
      },
      remove: async (id: string): Promise<boolean> => {
        if (!UUID_RE.test(id)) return false;
        const rows = await db
          .delete(connectors)
          .where(and(eq(connectors.id, id), ownConnector))
          .returning({ id: connectors.id });
        return rows.length > 0;
      },
      /**
       * Segredos cifrados (nome → blob do `encryptSecret`), só para quem vai decifrar e chamar a
       * ferramenta. Nunca devolver isto numa rota.
       */
      getSecrets: async (id: string): Promise<Record<string, string> | null> => {
        if (!UUID_RE.test(id)) return null;
        const [row] = await db
          .select({ secrets: connectors.secretsEncrypted })
          .from(connectors)
          .where(and(eq(connectors.id, id), ownConnector));
        return row?.secrets ?? null;
      },
    },
    connectorOauth: {
      /** Cliente do registro dinâmico deste servidor de autorização (P10-2). */
      getClient: async (issuer: string, redirectUri: string) => {
        const [row] = await db
          .select()
          .from(connectorOauthClients)
          .where(
            and(
              eq(connectorOauthClients.workspaceId, workspaceId),
              eq(connectorOauthClients.issuer, issuer),
              eq(connectorOauthClients.redirectUri, redirectUri),
            ),
          );
        return row ?? null;
      },
      saveClient: async (input: {
        issuer: string;
        redirectUri: string;
        clientId: string;
        clientSecretEncrypted: string | null;
      }) => {
        const [row] = await db
          .insert(connectorOauthClients)
          .values({ workspaceId, ...input })
          .onConflictDoUpdate({
            target: [
              connectorOauthClients.workspaceId,
              connectorOauthClients.issuer,
              connectorOauthClients.redirectUri,
            ],
            set: { clientId: input.clientId, clientSecretEncrypted: input.clientSecretEncrypted },
          })
          .returning();
        if (!row) throw new Error("falha ao salvar cliente OAuth");
        return row;
      },
      /** Esquece o cliente (o servidor recusou o client_id): o próximo login registra outro. */
      removeClient: async (issuer: string, redirectUri: string): Promise<void> => {
        await db
          .delete(connectorOauthClients)
          .where(
            and(
              eq(connectorOauthClients.workspaceId, workspaceId),
              eq(connectorOauthClients.issuer, issuer),
              eq(connectorOauthClients.redirectUri, redirectUri),
            ),
          );
      },
      createState: async (input: {
        userId: string;
        connectorId: string;
        dataEncrypted: string;
        expiresAt: Date;
      }): Promise<string> => {
        // Logins antigos do mesmo conector deixam de valer (só o último link funciona).
        await db
          .delete(connectorOauthStates)
          .where(
            and(
              eq(connectorOauthStates.workspaceId, workspaceId),
              eq(connectorOauthStates.connectorId, input.connectorId),
            ),
          );
        const [row] = await db
          .insert(connectorOauthStates)
          .values({ workspaceId, ...input })
          .returning({ id: connectorOauthStates.id });
        if (!row) throw new Error("falha ao gravar o login OAuth");
        return row.id;
      },
      /** Consome o login (uso único): apaga e devolve, mesmo vencido (quem chama confere). */
      takeState: async (id: string) => {
        if (!UUID_RE.test(id)) return null;
        const [row] = await db
          .delete(connectorOauthStates)
          .where(
            and(eq(connectorOauthStates.id, id), eq(connectorOauthStates.workspaceId, workspaceId)),
          )
          .returning();
        return row ?? null;
      },
    },
    connectorTools: {
      listFor: (connectorId: string): Promise<ConnectorTool[]> =>
        UUID_RE.test(connectorId) ? listFor(db, connectorId) : Promise.resolve([]),
      /** Só ids do workspace; ids repetidos, inválidos ou de fora são ignorados. Ordem da entrada. */
      getMany: async (ids: string[]): Promise<ConnectorTool[]> => {
        const wanted = [...new Set(ids.filter((id) => UUID_RE.test(id)))];
        if (wanted.length === 0) return [];
        const rows = await db
          .select()
          .from(connectorTools)
          .where(
            and(inArray(connectorTools.id, wanted), eq(connectorTools.workspaceId, workspaceId)),
          );
        const byId = new Map(rows.map((r) => [r.id, r]));
        return wanted.flatMap((id) => byId.get(id) ?? []);
      },
      /**
       * Troca a lista de ferramentas do conector numa transação: as que continuam (mesmo nome)
       * mantêm o id (e o `enabled`, se a entrada não mandar), as novas são criadas e as que saíram
       * são apagadas. Conector de outro workspace → `null`, nada gravado.
       */
      replaceForConnector: (
        connectorId: string,
        tools: NewConnectorTool[],
      ): Promise<ConnectorTool[] | null> => {
        if (!UUID_RE.test(connectorId)) return Promise.resolve(null);
        return db.transaction(async (tx) => {
          const [conn] = await tx
            .select({ kind: connectors.kind })
            .from(connectors)
            .where(and(eq(connectors.id, connectorId), ownConnector))
            .for("update");
          if (!conn) return null;
          const valid = parse(toolListFor(conn.kind), tools);
          const now = new Date();
          for (const t of valid) {
            const values = {
              workspaceId,
              connectorId,
              name: t.name,
              description: t.description,
              inputSchema: t.inputSchema,
              enabled: t.enabled ?? true,
              method: t.method ?? null,
              urlTemplate: t.urlTemplate ?? null,
              headers: t.headers ?? [],
              bodyTemplate: t.bodyTemplate ?? null,
              timeoutMs: t.timeoutMs,
            };
            await tx
              .insert(connectorTools)
              .values(values)
              .onConflictDoUpdate({
                target: [connectorTools.connectorId, connectorTools.name],
                set: {
                  description: values.description,
                  inputSchema: values.inputSchema,
                  enabled: t.enabled ?? sql`${connectorTools.enabled}`,
                  method: values.method,
                  urlTemplate: values.urlTemplate,
                  headers: values.headers,
                  bodyTemplate: values.bodyTemplate,
                  timeoutMs: values.timeoutMs,
                  updatedAt: now,
                },
              });
          }
          const names = valid.map((t) => t.name);
          await tx
            .delete(connectorTools)
            .where(
              and(
                eq(connectorTools.connectorId, connectorId),
                eq(connectorTools.workspaceId, workspaceId),
                ...(names.length > 0 ? [notInArray(connectorTools.name, names)] : []),
              ),
            );
          return listFor(tx, connectorId);
        });
      },
      /** Altera uma ferramenta; o resultado inteiro é validado de novo pelo tipo do conector. */
      update: async (id: string, patch: ConnectorToolPatch): Promise<ConnectorTool | null> => {
        if (!UUID_RE.test(id)) return null;
        const [current] = await db
          .select({ tool: connectorTools, kind: connectors.kind })
          .from(connectorTools)
          .innerJoin(connectors, eq(connectors.id, connectorTools.connectorId))
          .where(and(eq(connectorTools.id, id), eq(connectorTools.workspaceId, workspaceId)));
        if (!current) return null;
        const { tool } = current;
        const merged = {
          name: tool.name,
          description: tool.description,
          inputSchema: tool.inputSchema,
          enabled: tool.enabled,
          timeoutMs: tool.timeoutMs,
          ...(current.kind === "http"
            ? {
                method: tool.method,
                urlTemplate: tool.urlTemplate,
                headers: tool.headers,
                bodyTemplate: tool.bodyTemplate,
              }
            : {}),
          ...patch,
        };
        const v = parse(toolSchemaFor(current.kind) as typeof httpToolSchema, merged);
        const [row] = await db
          .update(connectorTools)
          .set({
            name: v.name,
            description: v.description,
            inputSchema: v.inputSchema,
            enabled: v.enabled ?? tool.enabled,
            method: v.method ?? null,
            urlTemplate: v.urlTemplate ?? null,
            headers: v.headers ?? [],
            bodyTemplate: v.bodyTemplate ?? null,
            timeoutMs: v.timeoutMs,
            updatedAt: new Date(),
          })
          .where(and(eq(connectorTools.id, id), eq(connectorTools.workspaceId, workspaceId)))
          .returning()
          .catch((err: unknown) => {
            if (isUniqueViolation(err)) throw new ConnectorValidationError(["name: nome repetido"]);
            throw err;
          });
        return row ?? null;
      },
    },
  };
}
