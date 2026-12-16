import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import {
  type ConnectorView,
  connectorFailure,
  discoverMcpTools,
  emptyHttpTool,
  exampleArgs,
  fieldsToSchema,
  groupConnectorTools,
  hostFromUrl,
  httpFormFromView,
  isSupportedToolName,
  mcpFormFromView,
  runToolTest,
  schemaToFields,
  type ToolView,
  testErrorLabel,
  toHttpPayload,
  toMcpPayload,
  urlVariables,
  validateHttpForm,
  validateMcpForm,
} from "./connectors";

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), apiFetch }));

beforeEach(() => apiFetch.mockReset());

const connector = (over: Partial<ConnectorView> = {}): ConnectorView => ({
  id: "c1",
  kind: "http",
  name: "Loja",
  description: "API da loja",
  allowedHosts: ["api.loja.com"],
  status: "ok",
  lastError: null,
  secretsPreview: { authorization: "••••1234" },
  config: {},
  toolsCount: 1,
  createdAt: "2026-12-15T12:00:00.000Z",
  updatedAt: "2026-12-15T12:00:00.000Z",
  ...over,
});

const tool = (over: Partial<ToolView> = {}): ToolView => ({
  id: "t1",
  connectorId: "c1",
  name: "pedido",
  description: "Status do pedido",
  inputSchema: {
    type: "object",
    properties: { pedido: { type: "string", description: "Número do pedido" } },
    required: ["pedido"],
    additionalProperties: false,
  },
  enabled: true,
  method: "GET",
  urlTemplate: "https://api.loja.com/pedidos/{{pedido}}",
  headers: [
    { name: "Authorization", value: null, secretRef: "authorization" },
    { name: "Accept", value: "application/json", secretRef: null },
  ],
  bodyTemplate: null,
  timeoutMs: 10_000,
  ...over,
});

describe("conectores: parâmetros", () => {
  it("editor de campos gera o JSON Schema e volta dele", () => {
    const schema = fieldsToSchema([
      { name: "pedido", type: "string", description: "Número do pedido", required: true },
      { name: "qtd", type: "integer", description: "", required: false },
    ]);
    expect(schema).toEqual({
      type: "object",
      properties: {
        pedido: { type: "string", description: "Número do pedido" },
        qtd: { type: "integer" },
      },
      required: ["pedido"],
      additionalProperties: false,
    });
    expect(schemaToFields(schema)).toEqual([
      { name: "pedido", type: "string", description: "Número do pedido", required: true },
      { name: "qtd", type: "integer", description: "", required: false },
    ]);
  });

  it("esquema que o editor simples não representa fica em JSON", () => {
    expect(schemaToFields({ type: "object", properties: { itens: { type: "array" } } })).toBeNull();
  });

  it("valores de exemplo para o painel Testar", () => {
    expect(
      exampleArgs({
        type: "object",
        properties: {
          pedido: { type: "string" },
          qtd: { type: "integer" },
          urgente: { type: "boolean" },
          cor: { type: "string", enum: ["azul", "verde"] },
        },
      }),
    ).toEqual({ pedido: "", qtd: 0, urgente: false, cor: "azul" });
  });
});

describe("conectores: URL", () => {
  it("lê as variáveis e o domínio da URL", () => {
    expect(urlVariables("https://api.loja.com/p/{{pedido}}?c={{ cliente }}&x={{pedido}}")).toEqual([
      "pedido",
      "cliente",
    ]);
    expect(hostFromUrl("https://API.loja.com:8443/p/{{pedido}}")).toBe("api.loja.com");
    expect(hostFromUrl("api.loja.com/x")).toBeNull();
    expect(hostFromUrl("https://{{host}}/x")).toBeNull();
  });
});

describe("conectores: formulário HTTP", () => {
  it("lê a ferramenta salva com o segredo só como prévia", () => {
    const form = httpFormFromView(connector(), [tool()]);
    expect(form.tools[0]?.headers[0]).toEqual({
      name: "Authorization",
      value: "",
      secret: true,
      secretRef: "authorization",
      preview: "••••1234",
    });
    expect(form.tools[0]?.timeoutSeconds).toBe("10");
    expect(form.tools[0]?.schemaMode).toBe("campos");
  });

  it("PATCH mantém o id, não reenvia segredo sem troca e apaga o que saiu", () => {
    const form = httpFormFromView(connector(), [tool()]);
    const payload = toHttpPayload(form, connector());
    expect(payload.secrets).toEqual({});
    expect(payload.tools[0]).toMatchObject({
      id: "t1",
      name: "pedido",
      method: "GET",
      timeoutMs: 10_000,
      headers: [
        { name: "Authorization", value: null, secretRef: "authorization" },
        { name: "Accept", value: "application/json", secretRef: null },
      ],
    });
    expect(payload.tools[0]).not.toHaveProperty("bodyTemplate");

    const t = form.tools[0];
    if (!t) throw new Error("sem ferramenta");
    t.headers = t.headers.slice(1);
    expect(toHttpPayload(form, connector()).secrets).toEqual({ authorization: null });

    t.headers.unshift({
      name: "X-Chave",
      value: "abc",
      secret: true,
      secretRef: null,
      preview: null,
    });
    const novo = toHttpPayload(form, connector());
    expect(novo.secrets).toEqual({ authorization: null, x_chave: "abc" });
    expect(novo.tools[0]?.headers[0]).toEqual({
      name: "X-Chave",
      value: null,
      secretRef: "x_chave",
    });
  });

  it("trocar um segredo manda o valor novo", () => {
    const form = httpFormFromView(connector(), [tool()]);
    const h = form.tools[0]?.headers[0];
    if (!h) throw new Error("sem cabeçalho");
    h.value = "Bearer novo";
    expect(toHttpPayload(form, connector()).secrets).toEqual({ authorization: "Bearer novo" });
  });

  it("criação: corpo JSON, esquema dos campos e domínios", () => {
    const t = emptyHttpTool();
    Object.assign(t, {
      name: "criar_pedido",
      description: "Cria",
      method: "POST",
      urlTemplate: "https://api.loja.com/pedidos",
      bodyText: '{"item":"{{item}}"}',
      fields: [{ name: "item", type: "string", description: "", required: true }],
    });
    const payload = toHttpPayload(
      { name: "Loja", description: "", allowedHosts: ["api.loja.com"], tools: [t] },
      null,
    );
    expect(payload).toEqual({
      kind: "http",
      name: "Loja",
      description: "",
      allowedHosts: ["api.loja.com"],
      secrets: {},
      tools: [
        {
          name: "criar_pedido",
          description: "Cria",
          method: "POST",
          urlTemplate: "https://api.loja.com/pedidos",
          headers: [],
          bodyTemplate: { item: "{{item}}" },
          timeoutMs: 10_000,
          enabled: true,
          inputSchema: {
            type: "object",
            properties: { item: { type: "string" } },
            required: ["item"],
            additionalProperties: false,
          },
        },
      ],
    });
  });

  it("valida nome, URL, domínio, corpo, tempo e variáveis sem parâmetro", () => {
    const t = emptyHttpTool();
    Object.assign(t, {
      name: "Pedido Status",
      urlTemplate: "https://outro.com/p/{{pedido}}",
      method: "POST",
      bodyText: "{ruim",
      timeoutSeconds: "31",
    });
    const errors = validateHttpForm({
      name: "",
      description: "",
      allowedHosts: ["api.loja.com"],
      tools: [t],
    });
    expect(errors).toEqual({
      name: "Informe o nome.",
      "tools.0.name": "Use de 1 a 48 letras minúsculas, números ou _.",
      "tools.0.description": "Explique para o modelo quando usar esta ferramenta.",
      "tools.0.urlTemplate": "O domínio outro.com não está nos domínios permitidos.",
      "tools.0.bodyText": "O corpo precisa ser um JSON válido.",
      "tools.0.timeoutSeconds": "Use um número inteiro de 1 a 30.",
      "tools.0.fields": "Crie o parâmetro pedido (ele aparece na URL).",
    });
  });

  it("nomes de ferramenta repetidos no mesmo conector", () => {
    const a = {
      ...emptyHttpTool(),
      name: "x",
      description: "d",
      urlTemplate: "https://api.loja.com/",
    };
    const b = { ...a };
    expect(
      validateHttpForm({
        name: "L",
        description: "",
        allowedHosts: ["api.loja.com"],
        tools: [a, b],
      }),
    ).toEqual({ "tools.1.name": "Já existe uma ferramenta com esse nome." });
  });
});

describe("conectores: formulário MCP", () => {
  it("lê o conector e monta o PATCH sem mexer no cabeçalho de autenticação", () => {
    const view = connector({
      kind: "mcp",
      config: { url: "https://mcp.loja.com/mcp", transport: "streamable_http" },
      secretsPreview: { authorization: "••••abcd" },
    });
    const form = mcpFormFromView(view, [
      tool({ id: "m1", name: "buscar", method: null, urlTemplate: null, headers: [] }),
    ]);
    expect(form).toMatchObject({
      url: "https://mcp.loja.com/mcp",
      transport: "streamable_http",
      authHeader: "",
      authPreview: "••••abcd",
      authAction: "manter",
    });
    form.selected = ["buscar"];
    const payload = toMcpPayload(form, view);
    expect(payload).not.toHaveProperty("authHeader");
    expect(payload.tools).toEqual([
      expect.objectContaining({ id: "m1", name: "buscar", enabled: true }),
    ]);
    form.authAction = "apagar";
    expect(toMcpPayload(form, view).authHeader).toBeNull();
    form.authAction = "trocar";
    form.authHeader = "Bearer x";
    expect(toMcpPayload(form, view).authHeader).toBe("Bearer x");
  });

  it("exige URL https e ao menos uma ferramenta escolhida", () => {
    const form = mcpFormFromView(null, []);
    form.name = "MCP";
    form.url = "ftp://x";
    expect(validateMcpForm(form)).toEqual({
      url: "Use um endereço http(s) completo.",
      tools: "Liste as ferramentas e escolha ao menos uma.",
    });
  });

  it("nunca manda ferramenta MCP com nome fora de [a-z0-9_]{1,48}", () => {
    expect(isSupportedToolName("buscar_pedido")).toBe(true);
    expect(isSupportedToolName("Buscar-Pedido")).toBe(false);
    expect(isSupportedToolName("x".repeat(49))).toBe(false);
    const form = mcpFormFromView(null, []);
    form.name = "MCP";
    form.url = "https://mcp.loja.com/mcp";
    form.available = [
      { name: "buscar", description: "", inputSchema: { type: "object" } },
      { name: "Get-Order", description: "", inputSchema: { type: "object" } },
    ];
    form.selected = ["Get-Order"];
    expect(validateMcpForm(form)).toEqual({
      tools: "Liste as ferramentas e escolha ao menos uma.",
    });
    form.selected = ["buscar", "Get-Order"];
    expect(toMcpPayload(form, null).tools.map((t) => t.name)).toEqual(["buscar"]);
  });
});

describe("conectores: chamadas", () => {
  it("Testar manda os argumentos e lê status, tempo e corpo", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, durationMs: 42, body: "{}", error: null });
    const r = await runToolTest("c1", "t1", { pedido: "1" });
    expect(apiFetch).toHaveBeenCalledWith("/api/connectors/c1/tools/t1/test", {
      method: "POST",
      body: { args: { pedido: "1" } },
    });
    expect(r).toMatchObject({ ok: true, status: 200, durationMs: 42 });
  });

  it("descobre ferramentas MCP e traduz as falhas", async () => {
    apiFetch.mockResolvedValue({ tools: [{ name: "a", description: "", inputSchema: {} }] });
    expect(
      await discoverMcpTools({ url: "https://m", transport: "sse", authHeader: null }),
    ).toHaveLength(1);
    expect(apiFetch).toHaveBeenCalledWith("/api/connectors/mcp/discover", {
      method: "POST",
      body: { url: "https://m", transport: "sse" },
    });
    expect(
      connectorFailure(
        new ApiError(422, "falha_mcp", { error: "falha_mcp", mensagem: "fora do ar" }),
      ).message,
    ).toBe("Não deu para falar com o servidor MCP: fora do ar");
    expect(connectorFailure(new ApiError(422, "endereco_nao_permitido")).message).toBe(
      "Esse endereço não é permitido (rede interna ou local).",
    );
    expect(connectorFailure(new ApiError(409, "segredo_ilegivel")).message).toMatch(
      /Não deu para ler o segredo salvo/,
    );
    expect(connectorFailure(new ApiError(404, "nao_encontrado")).message).toBe(
      "Conector não encontrado. Recarregue a página.",
    );
    expect(
      connectorFailure(
        new ApiError(400, "dados_invalidos", {
          issues: [
            { path: "tools.0.name" },
            { path: "name" },
            { path: "tools.1.timeoutMs" },
            { path: "tools.0.bodyTemplate" },
          ],
        }),
      ).fields,
    ).toEqual({
      "tools.0.name": "Valor inválido.",
      name: "Valor inválido.",
      "tools.1.timeoutSeconds": "Valor inválido.",
      "tools.0.bodyText": "Valor inválido.",
    });
  });

  it("erro do teste em português", () => {
    expect(testErrorLabel({ erro: "dominio_nao_permitido", mensagem: "host x" })).toBe(
      "domínio não permitido",
    );
    expect(testErrorLabel({ erro: "tempo_esgotado", mensagem: "Passou de 10 s" })).toBe(
      "Passou de 10 s",
    );
  });
});

describe("conectores: ferramentas no atendente", () => {
  const tool = (id: string, connectorId: string, connectorName: string, kind: "http" | "mcp") => ({
    id,
    connectorId,
    connectorName,
    connectorKind: kind,
    name: id,
    description: "",
    enabled: true,
  });

  it("agrupa por conector, na ordem recebida", () => {
    const groups = groupConnectorTools([
      tool("a", "c1", "Loja", "http"),
      tool("b", "c2", "Agenda", "mcp"),
      tool("c", "c1", "Loja", "http"),
    ]);
    expect(groups.map((g) => g.label)).toEqual([
      "Loja · Ferramenta HTTP",
      "Agenda · Servidor MCP remoto",
    ]);
    expect(groups[0]?.items.map((t) => t.id)).toEqual(["a", "c"]);
  });
});
