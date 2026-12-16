import { ApiError, apiFetch, errorMessage } from "./api";

/**
 * Conectores (Plano 6, Task 5): tipos do contrato e as regras puras das telas (editor de
 * parâmetros ↔ JSON Schema, formulários HTTP e MCP ↔ corpo do POST/PATCH, validação e erros em
 * português). Segredos nunca voltam da API: só a prévia (`••••` + 4 últimos).
 */

export type ConnectorKind = "http" | "mcp";
export type ConnectorStatus = "unknown" | "ok" | "error";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type McpTransport = "streamable_http" | "sse";

export type ConnectorView = {
  id: string;
  kind: ConnectorKind;
  name: string;
  description: string;
  allowedHosts: string[];
  status: ConnectorStatus;
  lastError: string | null;
  secretsPreview: Record<string, string>;
  config: { url?: string; transport?: McpTransport } & Record<string, unknown>;
  toolsCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ToolHeader = { name: string; value: string | null; secretRef: string | null };

export type ToolView = {
  id: string;
  connectorId: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  method: HttpMethod | null;
  urlTemplate: string | null;
  headers: ToolHeader[];
  bodyTemplate: unknown;
  timeoutMs: number;
};

/** GET /api/connectors/tools (editor do atendente). */
export type ConnectorToolOption = {
  id: string;
  connectorId: string;
  connectorName: string;
  connectorKind: ConnectorKind;
  name: string;
  description: string;
  enabled: boolean;
};

export type ConnectorDetail = { connector: ConnectorView; tools: ToolView[] };

export type TestResult = {
  ok: boolean;
  status: number | null;
  durationMs: number;
  body: string | null;
  error: { erro: string; mensagem: string } | null;
};

export type DiscoveredTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export const HTTP_METHODS: readonly HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
export const TOOL_NAME_PATTERN = /^[a-z0-9_]{1,48}$/;
export const KIND_LABEL: Record<ConnectorKind, string> = {
  http: "Ferramenta HTTP",
  mcp: "Servidor MCP remoto",
};
export const TRANSPORT_LABEL: Record<McpTransport, string> = {
  streamable_http: "HTTP (streamable)",
  sse: "SSE",
};

export function statusLabel(status: ConnectorStatus): {
  label: string;
  variant: "ok" | "destructive" | "secondary";
} {
  if (status === "ok") return { label: "Funcionando", variant: "ok" };
  if (status === "error") return { label: "Com erro", variant: "destructive" };
  return { label: "Não testado", variant: "secondary" };
}

// ——— Parâmetros (editor simples ↔ JSON Schema) ———

export type FieldType = "string" | "number" | "integer" | "boolean";
export const FIELD_TYPES: readonly { value: FieldType; label: string }[] = [
  { value: "string", label: "Texto" },
  { value: "number", label: "Número" },
  { value: "integer", label: "Número inteiro" },
  { value: "boolean", label: "Sim/não" },
];
export type SchemaField = {
  name: string;
  type: FieldType;
  description: string;
  required: boolean;
};

export function fieldsToSchema(fields: readonly SchemaField[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const f of fields) {
    const name = f.name.trim();
    if (!name) continue;
    properties[name] = {
      type: f.type,
      ...(f.description.trim() ? { description: f.description.trim() } : {}),
    };
  }
  return {
    type: "object",
    properties,
    required: fields.filter((f) => f.required && f.name.trim()).map((f) => f.name.trim()),
    additionalProperties: false,
  };
}

const TYPES = new Set<string>(["string", "number", "integer", "boolean"]);

/** Esquema → campos do editor; `null` quando o editor simples não o representa (fica em JSON). */
export function schemaToFields(schema: Record<string, unknown>): SchemaField[] | null {
  if (schema.type !== "object") return null;
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  if (typeof props !== "object") return null;
  const required = Array.isArray(schema.required) ? (schema.required as string[]) : [];
  const fields: SchemaField[] = [];
  for (const [name, p] of Object.entries(props)) {
    const extra = Object.keys(p).filter((k) => k !== "type" && k !== "description");
    if (!p || typeof p.type !== "string" || !TYPES.has(p.type) || extra.length > 0) return null;
    fields.push({
      name,
      type: p.type as FieldType,
      description: typeof p.description === "string" ? p.description : "",
      required: required.includes(name),
    });
  }
  return fields;
}

/** Argumentos de exemplo (por tipo) para o painel Testar. */
export function exampleArgs(schema: Record<string, unknown>): Record<string, unknown> {
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const out: Record<string, unknown> = {};
  for (const [name, p] of Object.entries(props)) {
    if (Array.isArray(p?.enum) && p.enum.length > 0) out[name] = p.enum[0];
    else if (p?.type === "integer" || p?.type === "number") out[name] = 0;
    else if (p?.type === "boolean") out[name] = false;
    else if (p?.type === "array") out[name] = [];
    else if (p?.type === "object") out[name] = {};
    else out[name] = "";
  }
  return out;
}

// ——— URL ———

const VAR = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;

export function urlVariables(template: string): string[] {
  return [...new Set([...template.matchAll(VAR)].map((m) => m[1] as string))];
}

/** Domínio da URL (sem porta), para preencher os domínios permitidos; `null` se não dá. */
export function hostFromUrl(url: string): string | null {
  if (!/^https?:\/\//i.test(url.trim())) return null;
  try {
    const host = new URL(url.trim()).hostname.toLowerCase();
    return host && !host.includes("{") && !host.includes("%7b") ? host : null;
  } catch {
    return null;
  }
}

function hostAllowed(host: string, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    const e = entry.trim().toLowerCase();
    if (e.startsWith("*.")) return host.endsWith(e.slice(1)) && host.length > e.length - 1;
    return e === host;
  });
}

// ——— Formulário HTTP ———

export type HeaderRow = {
  name: string;
  /** Valor digitado. Num segredo já salvo, vazio = manter (só a prévia aparece). */
  value: string;
  secret: boolean;
  /** Nome do segredo já salvo (cabeçalho secreto existente), senão `null`. */
  secretRef: string | null;
  preview: string | null;
};

export type HttpToolForm = {
  id?: string;
  name: string;
  description: string;
  method: HttpMethod;
  urlTemplate: string;
  headers: HeaderRow[];
  bodyText: string;
  timeoutSeconds: string;
  enabled: boolean;
  schemaMode: "campos" | "json";
  fields: SchemaField[];
  schemaText: string;
};

export type HttpConnectorForm = {
  name: string;
  description: string;
  allowedHosts: string[];
  tools: HttpToolForm[];
};

export function emptyHttpTool(): HttpToolForm {
  return {
    name: "",
    description: "",
    method: "GET",
    urlTemplate: "",
    headers: [],
    bodyText: "",
    timeoutSeconds: "10",
    enabled: true,
    schemaMode: "campos",
    fields: [],
    schemaText: JSON.stringify(fieldsToSchema([]), null, 2),
  };
}

export function httpFormFromView(
  connector: ConnectorView | null,
  tools: readonly ToolView[],
): HttpConnectorForm {
  if (!connector) {
    return { name: "", description: "", allowedHosts: [], tools: [emptyHttpTool()] };
  }
  return {
    name: connector.name,
    description: connector.description,
    allowedHosts: [...connector.allowedHosts],
    tools: tools.map((t) => {
      const fields = schemaToFields(t.inputSchema);
      return {
        id: t.id,
        name: t.name,
        description: t.description,
        method: t.method ?? "GET",
        urlTemplate: t.urlTemplate ?? "",
        headers: t.headers.map((h) => ({
          name: h.name,
          value: h.secretRef ? "" : (h.value ?? ""),
          secret: Boolean(h.secretRef),
          secretRef: h.secretRef,
          preview: h.secretRef ? (connector.secretsPreview[h.secretRef] ?? "••••") : null,
        })),
        bodyText:
          t.bodyTemplate === null || t.bodyTemplate === undefined
            ? ""
            : JSON.stringify(t.bodyTemplate, null, 2),
        timeoutSeconds: String(Math.round(t.timeoutMs / 1000)),
        enabled: t.enabled,
        schemaMode: fields ? "campos" : "json",
        fields: fields ?? [],
        schemaText: JSON.stringify(t.inputSchema, null, 2),
      };
    }),
  };
}

function schemaOf(t: HttpToolForm): Record<string, unknown> {
  return t.schemaMode === "campos"
    ? fieldsToSchema(t.fields)
    : (JSON.parse(t.schemaText) as Record<string, unknown>);
}

const slugSecret = (header: string) =>
  header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "") || "segredo";

export type HttpPayload = {
  kind?: "http";
  name: string;
  description: string;
  allowedHosts: string[];
  secrets: Record<string, string | null>;
  tools: Array<{
    id?: string;
    name: string;
    description: string;
    method: HttpMethod;
    urlTemplate: string;
    headers: ToolHeader[];
    bodyTemplate?: unknown;
    timeoutMs: number;
    enabled: boolean;
    inputSchema: Record<string, unknown>;
  }>;
};

/**
 * Formulário (já validado) → corpo do POST (`saved = null`) ou do PATCH. Segredo novo ou
 * trocado vai em `secrets`; segredo salvo sem troca não vai (o servidor mantém); segredo que
 * nenhum cabeçalho usa mais vai como `null` (apaga).
 */
export function toHttpPayload(form: HttpConnectorForm, saved: ConnectorView | null): HttpPayload {
  const secrets: Record<string, string | null> = {};
  const used = new Set<string>();
  const taken = new Set(Object.keys(saved?.secretsPreview ?? {}));
  const tools = form.tools.map((t) => {
    const headers: ToolHeader[] = t.headers
      .filter((h) => h.name.trim() !== "")
      .map((h) => {
        if (!h.secret) return { name: h.name.trim(), value: h.value, secretRef: null };
        let ref = h.secretRef;
        if (!ref) {
          const base = slugSecret(h.name);
          ref = base;
          for (let i = 2; taken.has(ref) || used.has(ref); i++) ref = `${base}_${i}`;
        }
        used.add(ref);
        if (h.value !== "") secrets[ref] = h.value;
        return { name: h.name.trim(), value: null, secretRef: ref };
      });
    const body = t.bodyText.trim();
    return {
      ...(t.id ? { id: t.id } : {}),
      name: t.name.trim(),
      description: t.description.trim(),
      method: t.method,
      urlTemplate: t.urlTemplate.trim(),
      headers,
      ...(body && t.method !== "GET" ? { bodyTemplate: JSON.parse(body) as unknown } : {}),
      timeoutMs: Number(t.timeoutSeconds) * 1000,
      enabled: t.enabled,
      inputSchema: schemaOf(t),
    };
  });
  for (const ref of taken) if (!used.has(ref)) secrets[ref] = null;
  return {
    ...(saved ? {} : { kind: "http" as const }),
    name: form.name.trim(),
    description: form.description.trim(),
    allowedHosts: form.allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean),
    secrets,
    tools,
  };
}

export type FieldErrors = Record<string, string>;

const isInt = (v: string, min: number, max: number) =>
  /^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= max;

const isJson = (text: string) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};

/** Validação no cliente; chave = caminho do campo (o mesmo que a API usa nos `issues`). */
export function validateHttpForm(form: HttpConnectorForm): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.name.trim()) errors.name = "Informe o nome.";
  if (form.tools.length === 0) errors.tools = "Crie ao menos uma ferramenta.";
  const names = new Set<string>();
  form.tools.forEach((t, i) => {
    const p = `tools.${i}`;
    const name = t.name.trim();
    if (!TOOL_NAME_PATTERN.test(name)) {
      errors[`${p}.name`] = "Use de 1 a 48 letras minúsculas, números ou _.";
    } else if (names.has(name)) {
      errors[`${p}.name`] = "Já existe uma ferramenta com esse nome.";
    }
    names.add(name);
    if (!t.description.trim()) {
      errors[`${p}.description`] = "Explique para o modelo quando usar esta ferramenta.";
    }
    const host = hostFromUrl(t.urlTemplate);
    if (!/^https?:\/\//i.test(t.urlTemplate.trim())) {
      errors[`${p}.urlTemplate`] = "Use um endereço http(s) completo.";
    } else if (host && !hostAllowed(host, form.allowedHosts)) {
      errors[`${p}.urlTemplate`] = `O domínio ${host} não está nos domínios permitidos.`;
    }
    if (t.method !== "GET" && t.bodyText.trim() && !isJson(t.bodyText)) {
      errors[`${p}.bodyText`] = "O corpo precisa ser um JSON válido.";
    }
    if (!isInt(t.timeoutSeconds, 1, 30)) {
      errors[`${p}.timeoutSeconds`] = "Use um número inteiro de 1 a 30.";
    }
    if (t.headers.some((h) => !h.name.trim() && (h.value || h.secret))) {
      errors[`${p}.headers`] = "Dê um nome a cada cabeçalho.";
    } else if (t.headers.some((h) => h.secret && !h.secretRef && !h.value)) {
      errors[`${p}.headers`] = "Preencha o valor do cabeçalho secreto.";
    }
    if (t.schemaMode === "json") {
      if (!isJson(t.schemaText))
        errors[`${p}.inputSchema`] = "Os parâmetros precisam ser um JSON válido.";
      return;
    }
    const fieldNames = t.fields.map((f) => f.name.trim());
    if (fieldNames.some((n) => !/^[A-Za-z0-9_]{1,64}$/.test(n))) {
      errors[`${p}.fields`] = "Use letras, números ou _ no nome de cada parâmetro.";
      return;
    }
    const missing = urlVariables(`${t.urlTemplate} ${t.method === "GET" ? "" : t.bodyText}`).filter(
      (v) => !fieldNames.includes(v),
    );
    if (missing.length > 0) {
      errors[`${p}.fields`] =
        `Crie o parâmetro ${missing.join(", ")} (${missing.length === 1 ? "ele aparece" : "eles aparecem"} na URL).`;
    }
  });
  return errors;
}

// ——— Formulário MCP ———

export type McpConnectorForm = {
  name: string;
  description: string;
  url: string;
  transport: McpTransport;
  /** Valor novo do cabeçalho de autenticação (usado em `trocar` ou na criação). */
  authHeader: string;
  authPreview: string | null;
  authAction: "manter" | "trocar" | "apagar";
  /** Ferramentas listadas (descobertas ou já salvas) e os nomes escolhidos. */
  available: DiscoveredTool[];
  selected: string[];
  /** Ids das já salvas, por nome (o PATCH mantém o id). */
  savedIds: Record<string, string>;
};

export function mcpFormFromView(
  connector: ConnectorView | null,
  tools: readonly ToolView[],
): McpConnectorForm {
  const preview = connector?.secretsPreview.authorization ?? null;
  return {
    name: connector?.name ?? "",
    description: connector?.description ?? "",
    url: typeof connector?.config.url === "string" ? connector.config.url : "",
    transport: connector?.config.transport === "sse" ? "sse" : "streamable_http",
    authHeader: "",
    authPreview: preview,
    authAction: connector && preview ? "manter" : "trocar",
    available: tools.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    })),
    selected: tools.filter((t) => t.enabled).map((t) => t.name),
    savedIds: Object.fromEntries(tools.map((t) => [t.name, t.id])),
  };
}

export type McpPayload = {
  kind?: "mcp";
  name: string;
  description: string;
  url: string;
  transport: McpTransport;
  authHeader?: string | null;
  tools: Array<{
    id?: string;
    name: string;
    description: string;
    inputSchema: Record<string, unknown>;
    enabled: boolean;
  }>;
};

/** Grava as listadas: escolhidas ligadas; as já salvas e desmarcadas ficam desligadas. */
export function toMcpPayload(form: McpConnectorForm, saved: ConnectorView | null): McpPayload {
  const auth =
    form.authAction === "apagar"
      ? { authHeader: null }
      : form.authAction === "trocar" && form.authHeader.trim()
        ? { authHeader: form.authHeader.trim() }
        : {};
  return {
    ...(saved ? {} : { kind: "mcp" as const }),
    name: form.name.trim(),
    description: form.description.trim(),
    url: form.url.trim(),
    transport: form.transport,
    ...(saved ? auth : "authHeader" in auth && auth.authHeader ? auth : {}),
    tools: form.available
      .filter((t) => isSupportedToolName(t.name))
      .filter((t) => form.selected.includes(t.name) || form.savedIds[t.name])
      .map((t) => ({
        ...(form.savedIds[t.name] ? { id: form.savedIds[t.name] } : {}),
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
        enabled: form.selected.includes(t.name),
      })),
  };
}

/** O servidor MCP pode oferecer nomes que o Botbot não aceita (o salvar recusaria). */
export function isSupportedToolName(name: string): boolean {
  return TOOL_NAME_PATTERN.test(name);
}

export function validateMcpForm(form: McpConnectorForm): FieldErrors {
  const errors: FieldErrors = {};
  if (!form.name.trim()) errors.name = "Informe o nome.";
  if (!/^https?:\/\/\S+$/i.test(form.url.trim())) errors.url = "Use um endereço http(s) completo.";
  if (!form.selected.some(isSupportedToolName))
    errors.tools = "Liste as ferramentas e escolha ao menos uma.";
  return errors;
}

// ——— Editor do atendente ———

/** Agrupa as ferramentas por conector, na ordem em que vieram. */
export function groupConnectorTools(tools: readonly ConnectorToolOption[]) {
  const groups = new Map<string, { label: string; items: ConnectorToolOption[] }>();
  for (const t of tools) {
    const g = groups.get(t.connectorId) ?? {
      label: `${t.connectorName} · ${KIND_LABEL[t.connectorKind]}`,
      items: [],
    };
    g.items.push(t);
    groups.set(t.connectorId, g);
  }
  return [...groups.values()];
}

// ——— Chamadas e erros ———

export function runToolTest(
  connectorId: string,
  toolId: string,
  args: Record<string, unknown>,
): Promise<TestResult> {
  return apiFetch<TestResult>(`/api/connectors/${connectorId}/tools/${toolId}/test`, {
    method: "POST",
    body: { args },
  });
}

export async function discoverMcpTools(input: {
  url: string;
  transport: McpTransport;
  authHeader: string | null;
}): Promise<DiscoveredTool[]> {
  const { tools } = await apiFetch<{ tools: DiscoveredTool[] }>("/api/connectors/mcp/discover", {
    method: "POST",
    body: {
      url: input.url,
      transport: input.transport,
      ...(input.authHeader ? { authHeader: input.authHeader } : {}),
    },
  });
  return tools;
}

export function testErrorLabel(error: { erro: string; mensagem: string }): string {
  if (error.erro === "dominio_nao_permitido") return "domínio não permitido";
  return error.mensagem || error.erro;
}

export function connectorFailure(err: unknown): { fields: FieldErrors; message: string } {
  if (!(err instanceof ApiError)) return { fields: {}, message: errorMessage(err) };
  const body = err.body as { mensagem?: unknown; issues?: unknown } | undefined;
  const detail = typeof body?.mensagem === "string" ? body.mensagem : "";
  switch (err.code) {
    case "falha_mcp":
      return {
        fields: {},
        message: `Não deu para falar com o servidor MCP${detail ? `: ${detail}` : "."}`,
      };
    case "endereco_nao_permitido":
      return { fields: {}, message: "Esse endereço não é permitido (rede interna ou local)." };
    case "nao_encontrado":
    case "not_found":
      return { fields: {}, message: "Conector não encontrado. Recarregue a página." };
    case "segredo_ilegivel":
      return {
        fields: {},
        message:
          "Não deu para ler o segredo salvo deste conector (a chave do servidor mudou). Edite o conector e informe o segredo de novo.",
      };
    case "dados_invalidos":
    case "invalid_body": {
      const fields: FieldErrors = {};
      const issues = Array.isArray(body?.issues) ? body.issues : [];
      for (const issue of issues as { path?: unknown }[]) {
        if (typeof issue?.path !== "string") continue;
        const path = issue.path
          .split(".")
          .slice(0, 3)
          .join(".")
          .replace(/\.timeoutMs$/, ".timeoutSeconds")
          .replace(/\.bodyTemplate$/, ".bodyText");
        fields[path] ??= "Valor inválido.";
      }
      return { fields, message: "Confira os campos destacados." };
    }
  }
  return { fields: {}, message: errorMessage(err) };
}
