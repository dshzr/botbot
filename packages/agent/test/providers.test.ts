import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { generateText, streamText, tool } from "ai";
import { fetch as undiciFetch } from "undici";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type AiSdkProvider,
  assertSafeBaseUrl,
  createGuardedDispatcher,
  createGuardedFetch,
  createProvider,
  isBlockedAddress,
  isProviderKindAllowed,
  MAX_RESPONSE_BYTES,
  type ModelProvider,
  type ProviderRecord,
  UnsafeBaseUrlError,
} from "../src/index.ts";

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
  workspaceId: "0195f3c2-7b1e-7d3a-8c4e-123456789abc",
  kind: "openrouter",
  baseUrl: null,
  secret: SECRET,
  ...over,
});
const test = { nodeEnv: "test", dataDir: "/tmp/botbot-test-unused" } as const;

/** Estreita para o provedor do AI SDK (os testes de `languageModel`). */
function sdk(provider: ModelProvider): AiSdkProvider {
  if (provider.type !== "ai-sdk") throw new Error("esperava provedor ai-sdk");
  return provider;
}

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

  it("openai_compatible esconde modelos que não conversam (embeddings, rerank, áudio)", async () => {
    handler = json({
      data: [
        { id: "qwen2.5:1.5b" },
        { id: "bge-m3:latest" },
        { id: "nomic-embed-text:latest" },
        { id: "BAAI/bge-reranker-v2-m3" },
        { id: "intfloat/e5-large" },
        { id: "all-minilm:l6-v2" },
        { id: "whisper-large-v3" },
        { id: "llama3.2:3b" },
        { id: "gemma3:4b" },
      ],
    });
    const models = await createProvider(
      rec({ kind: "openai_compatible", baseUrl: `${base}/v1`, secret: null }),
      test,
    ).listModels();
    expect(models.map((m) => m.id)).toEqual(["qwen2.5:1.5b", "llama3.2:3b", "gemma3:4b"]);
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
    expect(() =>
      createProvider(rec({ kind: "fake" }), {
        nodeEnv: "production",
        dataDir: "/tmp/botbot-test-unused",
      }),
    ).toThrow();
  });

  const fake = () => sdk(createProvider(rec({ kind: "fake", secret: null }), test));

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
      const m = sdk(createProvider(rec({ kind }), test)).languageModel("x");
      expect(typeof m).toBe("object");
    }
    const m = sdk(createProvider(rec({ kind: "openai_compatible", baseUrl: `${base}/v1` }), test));
    expect(typeof m.languageModel("x")).toBe("object");
    expect(seen).toHaveLength(0);
  });
});

describe("erros do provedor não refletem o corpo", () => {
  const p = () => createProvider(rec({ kind: "openai", baseUrl: `${base}/v1` }), test);

  it("corpo não-JSON → só 'HTTP <status>'", async () => {
    handler = (_req, res) => res.writeHead(500).end(`<html>stack trace ${SECRET} interno</html>`);
    expect(await p().testConnection()).toEqual({ ok: false, error: "HTTP 500" });
  });

  it("JSON com error.message → mensagem sem o segredo e limitada a 300 caracteres", async () => {
    handler = json({ error: { message: `chave ${SECRET} ${"x".repeat(1000)}` } }, 403);
    const r = await p().testConnection();
    if (r.ok) throw new Error("esperava falha");
    expect(r.error.startsWith("HTTP 403: chave ••••")).toBe(true);
    expect(r.error).not.toContain(SECRET);
    expect(r.error.length).toBeLessThanOrEqual("HTTP 403: ".length + 300);
  });

  it("falha de rede → 'connection_failed' genérico", async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, "127.0.0.1", r));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const r = await createProvider(
      rec({ kind: "openai", baseUrl: `http://127.0.0.1:${port}/v1` }),
      test,
    ).testConnection();
    expect(r).toEqual({ ok: false, error: "connection_failed" });
  });

  it("resposta acima do limite (sem content-length) → aborta com response_too_large", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const chunk = "x".repeat(1024 * 1024);
      for (let i = 0; i <= MAX_RESPONSE_BYTES / chunk.length; i++) res.write(chunk);
      res.end();
    };
    expect(await p().testConnection()).toEqual({ ok: false, error: "response_too_large" });
  });

  it("content-length declarado acima do limite → response_too_large", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-length": String(MAX_RESPONSE_BYTES + 1) });
      res.end();
    };
    expect(await p().testConnection()).toEqual({ ok: false, error: "response_too_large" });
  });
});

describe("baseUrl: link-local e metadados bloqueados", () => {
  it("isBlockedAddress: link-local, metadados e formas mapeadas; privado e loopback liberados", () => {
    for (const a of [
      "169.254.169.254",
      "169.254.0.1",
      "fe80::1",
      "febf::1",
      "fd00:ec2::254",
      "::ffff:169.254.169.254",
      "::ffff:a9fe:a9fe",
      "[::ffff:a9fe:a9fe]",
      "64:ff9b::a9fe:a9fe",
    ]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of ["127.0.0.1", "10.0.0.1", "192.168.1.10", "172.17.0.2", "::1", "fd12::1"]) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });

  it("assertSafeBaseUrl: nomes de metadados, IP literal e nome que resolve para link-local", async () => {
    for (const url of [
      "http://169.254.169.254/latest",
      "http://[::ffff:169.254.169.254]/",
      "http://[fe80::1]:8080/v1",
      "http://metadata.google.internal/computeMetadata",
      "http://METADATA./",
    ]) {
      await expect(assertSafeBaseUrl(url), url).rejects.toBeInstanceOf(UnsafeBaseUrlError);
    }
    const lookup = async () => [{ address: "10.0.0.5" }, { address: "169.254.169.254" }];
    await expect(assertSafeBaseUrl("http://ruim.example/v1", { lookup })).rejects.toBeInstanceOf(
      UnsafeBaseUrlError,
    );
    const ok = async () => [{ address: "172.18.0.4" }];
    await expect(
      assertSafeBaseUrl("http://ollama:11434/v1", { lookup: ok }),
    ).resolves.toBeUndefined();
    await expect(assertSafeBaseUrl("http://127.0.0.1:11434/v1")).resolves.toBeUndefined();
    const fails = async () => {
      throw new Error("ENOTFOUND");
    };
    await expect(
      assertSafeBaseUrl("http://sumiu.example", { lookup: fails, allowUnresolved: true }),
    ).resolves.toBeUndefined();
    await expect(assertSafeBaseUrl("http://sumiu.example", { lookup: fails })).rejects.toThrow();
  });

  it("listModels/testConnection não mandam a chave para endereço bloqueado", async () => {
    const r = await createProvider(
      rec({ kind: "openai", baseUrl: "http://169.254.169.254/v1" }),
      test,
    ).testConnection();
    expect(r).toEqual({ ok: false, error: "base_url_not_allowed" });
  });

  it("languageModel também passa pela checagem", async () => {
    const m = sdk(
      createProvider(
        rec({ kind: "openai_compatible", baseUrl: "http://169.254.169.254/v1" }),
        test,
      ),
    ).languageModel("x");
    await expect(generateText({ model: m, prompt: "oi", maxRetries: 0 })).rejects.toThrow(
      /base_url_not_allowed/,
    );
  });
});

describe("metadados extras, 0.0.0.0/8 e ::", () => {
  it("bloqueia Alibaba, Oracle, 0/8 e :: (inclusive mapeados); vizinhos e ::1 passam", () => {
    for (const a of [
      "100.100.100.200",
      "192.0.0.192",
      "0.0.0.0",
      "0.1.2.3",
      "::",
      "::ffff:100.100.100.200",
      "::ffff:192.0.0.192",
      "::ffff:0.0.0.0",
      "64:ff9b::6464:64c8",
    ]) {
      expect(isBlockedAddress(a), a).toBe(true);
    }
    for (const a of ["::1", "100.100.100.201", "100.64.0.1", "192.0.0.191", "1.0.0.1"]) {
      expect(isBlockedAddress(a), a).toBe(false);
    }
  });
});

describe("dispatcher protegido (DNS rebinding)", () => {
  it("lookup muda entre a pré-checagem e a conexão → conexão recusada", async () => {
    let calls = 0;
    const lookup = async () => {
      calls++;
      return [{ address: calls === 1 ? "93.184.216.34" : "169.254.169.254" }];
    };
    const f = createGuardedFetch({ lookup });
    await expect(f("http://rebind.test/v1/models")).rejects.toBeInstanceOf(UnsafeBaseUrlError);
    expect(calls).toBe(2);
  });

  it("conecta só no endereço conferido pelo lookup", async () => {
    handler = json({ data: [] });
    const port = new URL(base).port;
    const f = createGuardedFetch({ lookup: async () => [{ address: "127.0.0.1" }] });
    const res = await f(`http://local.test:${port}/v1/models`);
    expect(res.status).toBe(200);
    expect(seen[0]?.headers.host).toBe(`local.test:${port}`);
  });

  it("qualquer endereço bloqueado na resposta do DNS recusa a conexão", async () => {
    const dispatcher = createGuardedDispatcher({
      lookup: async () => [{ address: "127.0.0.1" }, { address: "fe80::1" }],
    });
    const port = new URL(base).port;
    const err = await undiciFetch(`http://misto.test:${port}/`, { dispatcher }).catch((e) => e);
    expect(err.cause).toBeInstanceOf(UnsafeBaseUrlError);
    expect(seen).toHaveLength(0);
  });

  it("IP literal bloqueado e nome de metadados são recusados no próprio dispatcher", async () => {
    const dispatcher = createGuardedDispatcher({ lookup: async () => [{ address: "127.0.0.1" }] });
    for (const url of [
      "http://169.254.169.254/latest",
      "http://100.100.100.200/",
      "http://[::ffff:192.0.0.192]/",
      "http://0.0.0.0/",
      "http://metadata.google.internal/",
    ]) {
      const err = await undiciFetch(url, { dispatcher }).catch((e) => e);
      expect(err.cause, url).toBeInstanceOf(UnsafeBaseUrlError);
    }
  });
});
