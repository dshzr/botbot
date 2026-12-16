import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { newId } from "../ids.ts";
import { workspaces } from "./workspaces.ts";

export const CONNECTOR_KINDS = ["http", "mcp"] as const;
export type ConnectorKind = (typeof CONNECTOR_KINDS)[number];

/** `pending`: conector do catálogo esperando o dono terminar o login (P10-4). */
export const CONNECTOR_STATUSES = ["unknown", "ok", "error", "pending"] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

export const CONNECTOR_HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type ConnectorHttpMethod = (typeof CONNECTOR_HTTP_METHODS)[number];

/** Nome de ferramenta que o modelo vê: `[a-z0-9_]{1,48}` (repositório e CHECK do banco). */
export const CONNECTOR_TOOL_NAME_RE = /^[a-z0-9_]{1,48}$/;
export const CONNECTOR_TOOL_TIMEOUT_MIN_MS = 1_000;
export const CONNECTOR_TOOL_TIMEOUT_MAX_MS = 30_000;
export const CONNECTOR_TOOL_TIMEOUT_DEFAULT_MS = 10_000;

/** Cabeçalho de ferramenta HTTP: valor fixo OU referência a um segredo do conector. */
export type ConnectorToolHeader = { name: string; value: string | null; secretRef: string | null };

/**
 * Conector (HTTP ou servidor MCP remoto). `config` nunca leva segredo. `secrets_encrypted` é o
 * mapa nome → blob do `encryptSecret` (AES-256-GCM, cifrado por quem chama); `secrets_preview` é o
 * mapa nome → prévia (`••••` + 4 últimos, ou só `••••`). O repositório só devolve a prévia.
 */
export const connectors = pgTable(
  "connectors",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: CONNECTOR_KINDS }).notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    allowedHosts: text("allowed_hosts").array().notNull().default(sql`'{}'::text[]`),
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    secretsEncrypted: jsonb("secrets_encrypted")
      .$type<Record<string, string>>()
      .notNull()
      .default({}),
    secretsPreview: jsonb("secrets_preview").$type<Record<string, string>>().notNull().default({}),
    status: text("status", { enum: CONNECTOR_STATUSES }).notNull().default("unknown"),
    lastError: text("last_error"),
    /** Entrada do catálogo (P10-3) de onde o conector veio; no máximo um por workspace. */
    catalogId: text("catalog_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("connectors_workspace_id_idx").on(t.workspaceId),
    uniqueIndex("connectors_workspace_catalog_unique")
      .on(t.workspaceId, t.catalogId)
      .where(sql`${t.catalogId} is not null`),
    check("connectors_kind_check", sql`${t.kind} in ('http', 'mcp')`),
    check(
      "connectors_status_check",
      sql`${t.status} in ('unknown', 'ok', 'error', 'pending')`,
    ),
  ],
);

/**
 * Ferramenta de um conector. Para HTTP: `method`, `url_template`, `headers`, `body_template` e
 * `timeout_ms`; para MCP ficam nulos/vazios (o servidor descreve a ferramenta).
 */
export const connectorTools = pgTable(
  "connector_tools",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    inputSchema: jsonb("input_schema").$type<Record<string, unknown>>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    method: text("method", { enum: CONNECTOR_HTTP_METHODS }),
    urlTemplate: text("url_template"),
    headers: jsonb("headers").$type<ConnectorToolHeader[]>().notNull().default([]),
    bodyTemplate: jsonb("body_template").$type<unknown>(),
    timeoutMs: integer("timeout_ms").notNull().default(CONNECTOR_TOOL_TIMEOUT_DEFAULT_MS),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("connector_tools_connector_name_unique").on(t.connectorId, t.name),
    index("connector_tools_workspace_id_idx").on(t.workspaceId),
    check("connector_tools_name_check", sql`${t.name} collate "C" ~ '^[a-z0-9_]{1,48}$'`),
    check("connector_tools_timeout_check", sql`${t.timeoutMs} between 1000 and 30000`),
    check(
      "connector_tools_method_check",
      sql`${t.method} is null or ${t.method} in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE')`,
    ),
  ],
);

/**
 * Cliente OAuth registrado por Dynamic Client Registration (RFC 7591), por workspace e servidor de
 * autorização (P10-2). `client_secret_encrypted` é o blob do `encryptSecret` (quase sempre nulo:
 * o Botbot se registra como cliente público com PKCE).
 */
export const connectorOauthClients = pgTable(
  "connector_oauth_clients",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    issuer: text("issuer").notNull(),
    redirectUri: text("redirect_uri").notNull(),
    clientId: text("client_id").notNull(),
    clientSecretEncrypted: text("client_secret_encrypted"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("connector_oauth_clients_unique").on(t.workspaceId, t.issuer, t.redirectUri),
  ],
);

/**
 * Login OAuth em andamento (P10-4/P10-5): uso único, vence em 10 min. `data_encrypted` guarda o
 * code verifier do PKCE e o que o callback confere (issuer, redirect, resource), cifrado.
 */
export const connectorOauthStates = pgTable(
  "connector_oauth_states",
  {
    id: uuid("id").primaryKey().$defaultFn(newId),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    connectorId: uuid("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    dataEncrypted: text("data_encrypted").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("connector_oauth_states_connector_idx").on(t.connectorId)],
);
