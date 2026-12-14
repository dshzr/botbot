import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { generateText, streamText, tool } from "ai";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createProvider, isProviderKindAllowed, type ProviderRecord } from "../src/index.ts";

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/** Servidor HTTP falso; cada teste define o `handler` e lê os pedidos recebidos. */
let handler: Handler = (_req, res) => res.writeHead(500).end();
const seen: { url: string; headers: IncomingMessage["headers"] }[] = [];
let server: Server;
let base: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push({ url: req.url ?? "", headers: req.headers });
    handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
afterEach(() => {
  seen.length = 0;
});

function json(body: unknown, status = 200): Handler {
  return (_req, res) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

const SECRET = "sk-live-abcdef";
const rec = (over: Partial<ProviderRecord>): ProviderRecord => ({
  id: "p1",
  kind: "openrouter",
  baseUrl: null,
  secret: SECRET,
  ...over,
});
const test = { nodeEnv: "test" } as const;

describe("openrouter", () => {
  it("listModels converte o formato de /api/v1/models com preços por milhão", async () => {
    handler = json({
      data: [
        {
          id: "anthropic/claude-sonnet-4.5",
          name: "Anthropic: Claude Sonnet 4.5",
          context_length: 1000000,
          pricing: { prompt: "0.000003", completion: "0.000015" },
          architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
          supported_parameters: ["tools", "tool_choice", "temperature"],
        },
        {
          id: "openrouter/auto",
          name: "Auto Router",
          context_length: null,
          pricing: { prompt: "-1", completion: "-1" },
          architecture: { input_modalities: ["text"] },
          supported_parameters: [],
        },
        { id: "misterioso/x" },
      ],
    });
    const models = await createProvider(rec({ baseUrl: `${base}/api/v1` }), test).listModels();

    expect(seen[0]?.url).toBe("/api/v1/models");
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(models).toEqual([
      {
        id: "anthropic/claude-sonnet-4.5",
        label: "Anthropic: Claude Sonnet 4.5",
        contextTokens: 1000000,
        vision: true,
        tools: true,
        priceInPerMTok: 3,
        priceOutPerMTok: 15,
      },
      {
        id: "openrouter/auto",
        label: "Auto Router",
        contextTokens: null,
        vision: false,
        tools: false,
        priceInPerMTok: null,
        priceOutPerMTok: null,
      },
      {
        id: "misterioso/x",
        label: "misterioso/x",
        contextTokens: null,
        vision: false,
        tools: false,
        priceInPerMTok: null,
        priceOutPerMTok: null,
      },
    ]);
  });

  it("testConnection com chave inválida → ok:false sem a chave na mensagem", async () => {
    handler = json({ error: { message: `Chave inválida: ${SECRET}`, code: 401 } }, 401);
    const r = await createProvider(rec({ baseUrl: `${base}/api/v1` }), test).testConnection();
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain("401");
    expect(r.error).not.toContain(SECRET);
  });

  it("não segue redirecionamento ao mandar a chave", async () => {
    handler = (_req, res) => {
      res.writeHead(302, { location: "http://example.invalid/roubar" }).end();
    };
    const r = await createProvider(rec({ baseUrl: `${base}/api/v1` }), test).testConnection();
    expect(r.ok).toBe(false);
    expect(seen).toHaveLength(1);
  });
});

describe("outros provedores: listModels", () => {
  it("anthropic usa x-api-key e anthropic-version", async () => {
    handler = json({
      data: [{ id: "claude-sonnet-4-5", display_name: "Claude Sonnet 4.5", type: "model" }],
      has_more: false,
    });
    const models = await createProvider(
      rec({ kind: "anthropic", baseUrl: `${base}/v1` }),
      test,
    ).listModels();
    expect(seen[0]?.url).toMatch(/^\/v1\/models/);
    expect(seen[0]?.headers["x-api-key"]).toBe(SECRET);
    expect(seen[0]?.headers["anthropic-version"]).toBeTruthy();
    expect(models[0]).toMatchObject({ id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" });
    expect(models[0]?.priceInPerMTok).toBeNull();
  });

  it("openai usa Bearer e devolve os ids", async () => {
    handler = json({ data: [{ id: "gpt-5", object: "model", owned_by: "openai" }] });
    const models = await createProvider(
      rec({ kind: "openai", baseUrl: `${base}/v1` }),
      test,
    ).listModels();
    expect(seen[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(models.map((m) => m.id)).toEqual(["gpt-5"]);
  });

  it("google usa x-goog-api-key (fora da URL) e só modelos de generateContent", async () => {
    handler = json({
      models: [
        {
          name: "models/gemini-2.5-flash",
          displayName: "Gemini 2.5 Flash",
          inputTokenLimit: 1048576,
          supportedGenerationMethods: ["generateContent", "countTokens"],
        },
        {
          name: "models/text-embedding-004",
          displayName: "Embedding",
          supportedGenerationMethods: ["embedContent"],
        },
      ],
    });
    const models = await createProvider(
      rec({ kind: "google", baseUrl: `${base}/v1beta` }),
      test,
    ).listModels();
    expect(seen[0]?.headers["x-goog-api-key"]).toBe(SECRET);
    expect(seen[0]?.url).not.toContain(SECRET);
    expect(models).toEqual([
      expect.objectContaining({
        id: "gemini-2.5-flash",
        label: "Gemini 2.5 Flash",
        contextTokens: 1048576,
      }),
    ]);
  });

  it("openai_compatible exige baseUrl e funciona sem chave", async () => {
    expect(() => createProvider(rec({ kind: "openai_compatible", baseUrl: null }), test)).toThrow();
    handler = json({ data: [{ id: "llama3.2" }] });
    const models = await createProvider(
      rec({ kind: "openai_compatible", baseUrl: `${base}/v1`, secret: null }),
      test,
    ).listModels();
    expect(seen[0]?.url).toBe("/v1/models");
    expect(seen[0]?.headers.authorization).toBeUndefined();
    expect(models.map((m) => m.id)).toEqual(["llama3.2"]);
  });

  it("provedor que exige chave, sem chave → testConnection ok:false", async () => {
    const r = await createProvider(rec({ kind: "openai", secret: null }), test).testConnection();
    expect(r.ok).toBe(false);
  });
});

describe("fake", () => {
  it("recusado fora de NODE_ENV=test", () => {
    expect(isProviderKindAllowed("fake", "production")).toBe(false);
    expect(isProviderKindAllowed("fake", "development")).toBe(false);
    expect(isProviderKindAllowed("fake", "test")).toBe(true);
    expect(isProviderKindAllowed("openai", "production")).toBe(true);
    expect(() => createProvider(rec({ kind: "fake" }), { nodeEnv: "production" })).toThrow();
  });

  const fake = () => createProvider(rec({ kind: "fake", secret: null }), test);

  it("responde 'eco: <última mensagem>'", async () => {
    const r = await generateText({
      model: fake().languageModel("eco"),
      messages: [
        { role: "user", content: "primeira" },
        { role: "assistant", content: "ok" },
        { role: "user", content: "olá mundo" },
      ],
    });
    expect(r.text).toBe("eco: olá mundo");
  });

  it("#ferramenta:<nome> chama a ferramenta com {} e depois responde", async () => {
    const calls: unknown[] = [];
    const r = await generateText({
      model: fake().languageModel("eco"),
      prompt: "preciso disso #ferramenta:buscar",
      tools: {
        buscar: tool({
          description: "busca",
          inputSchema: z.object({}),
          execute: async (input) => {
            calls.push(input);
            return { achou: true };
          },
        }),
      },
      stopWhen: () => false,
    });
    expect(calls).toEqual([{}]);
    expect(r.steps[0]?.toolCalls[0]?.toolName).toBe("buscar");
    expect(r.text).toBe("eco: preciso disso #ferramenta:buscar");
  });

  it("#falha lança erro", async () => {
    await expect(
      generateText({ model: fake().languageModel("eco"), prompt: "#falha", maxRetries: 0 }),
    ).rejects.toThrow();
  });

  it("funciona em streaming", async () => {
    const r = streamText({ model: fake().languageModel("eco"), prompt: "oi" });
    expect(await r.text).toBe("eco: oi");
  });

  it("listModels e testConnection", async () => {
    expect((await fake().listModels()).length).toBeGreaterThan(0);
    expect(await fake().testConnection()).toEqual({ ok: true });
  });
});

describe("languageModel dos provedores reais", () => {
  it("cria o modelo do AI SDK sem chamar a rede", () => {
    for (const kind of ["openrouter", "anthropic", "openai", "google"] as const) {
      const m = createProvider(rec({ kind }), test).languageModel("x");
      expect(typeof m).toBe("object");
    }
    const m = createProvider(rec({ kind: "openai_compatible", baseUrl: `${base}/v1` }), test);
    expect(typeof m.languageModel("x")).toBe("object");
    expect(seen).toHaveLength(0);
  });
});
