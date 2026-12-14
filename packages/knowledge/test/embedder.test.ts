import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProviderRecord } from "@botbot/agent";
import { afterEach, describe, expect, it } from "vitest";
import {
  createEmbedder,
  EMBEDDING_DIMS,
  EmbeddingError,
  type EmbeddingTarget,
  fakeVector,
} from "../src/embedder.ts";

const fakeProvider: ProviderRecord = {
  id: "p",
  workspaceId: "w",
  kind: "fake",
  baseUrl: null,
  secret: null,
};
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * (b[i] ?? 0), 0);

describe("embedder fake", () => {
  const opts = { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" } as const;
  const embedder = createEmbedder({ kind: "provider", provider: fakeProvider, model: "x" }, opts);

  it("devolve vetores de 1024, iguais para o mesmo texto", async () => {
    const [a1, a2, b] = await embedder.embed(["a", "a", "b"]);
    expect(a1).toHaveLength(EMBEDDING_DIMS);
    expect(b).toHaveLength(EMBEDDING_DIMS);
    expect(a1).toEqual(a2);
    expect(a1).not.toEqual(b);
  });

  it("textos com palavras em comum ficam mais próximos", () => {
    const base = fakeVector("m", "horário de funcionamento da loja");
    const near = fakeVector("m", "qual o horário da loja");
    const far = fakeVector("m", "política de reembolso internacional");
    expect(cosine(base, near)).toBeGreaterThan(cosine(base, far));
  });

  it("o modelo muda o vetor", () => {
    expect(fakeVector("m1", "oi")).not.toEqual(fakeVector("m2", "oi"));
  });

  it("recusa fora de NODE_ENV=test", () => {
    expect(() =>
      createEmbedder(
        { kind: "provider", provider: fakeProvider, model: "x" },
        { nodeEnv: "production", ollamaUrl: "http://127.0.0.1:1/v1" },
      ),
    ).toThrow(EmbeddingError);
  });
});

describe("tipos sem suporte", () => {
  it.each(["anthropic", "openrouter"] as const)("%s → sem_suporte", (kind) => {
    const provider: ProviderRecord = {
      id: "p",
      workspaceId: "w",
      kind,
      baseUrl: null,
      secret: "k",
    };
    expect(() =>
      createEmbedder(
        { kind: "provider", provider, model: "m" },
        { nodeEnv: "test", ollamaUrl: "http://127.0.0.1:1/v1" },
      ),
    ).toThrowError(expect.objectContaining({ code: "sem_suporte" }));
  });
});

describe("servidor compatível com OpenAI (local)", () => {
  let server: Server | undefined;
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())));

  type Handler = (body: { input: string[] }) => { status: number; json: unknown };
  async function start(handler: Handler) {
    const calls: { input: string[]; auth: string | undefined }[] = [];
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => {
        raw += c;
      });
      req.on("end", () => {
        const body = JSON.parse(raw) as { input: string[] };
        calls.push({ input: body.input, auth: req.headers.authorization });
        const out = handler(body);
        res.writeHead(out.status, { "content-type": "application/json" });
        res.end(JSON.stringify(out.json));
      });
    });
    await new Promise<void>((r) => server?.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    return { url, calls };
  }
  const vectors =
    (dims: number): Handler =>
    (body) => ({
      status: 200,
      json: {
        object: "list",
        data: body.input.map((_, index) => ({
          object: "embedding",
          index,
          embedding: new Array(dims).fill(0.5),
        })),
        usage: { prompt_tokens: 1, total_tokens: 1 },
      },
    });
  const ollama = (model = "bge-m3"): EmbeddingTarget => ({ kind: "ollama-local", model });

  it("Ollama: devolve 1024 números por texto", async () => {
    const { url } = await start(vectors(1024));
    const e = createEmbedder(ollama(), { nodeEnv: "development", ollamaUrl: url });
    expect(e.model).toBe("bge-m3");
    const out = await e.embed(["oi", "tchau"]);
    expect(out).toHaveLength(2);
    expect(out[0]).toHaveLength(1024);
  });

  it("vetores de 768 → dimensao_errada", async () => {
    const { url } = await start(vectors(768));
    const e = createEmbedder(ollama(), { nodeEnv: "development", ollamaUrl: url });
    await expect(e.embed(["oi"])).rejects.toMatchObject({ code: "dimensao_errada" });
  });

  it("401 com a chave no corpo → indisponivel, sem a chave na mensagem", async () => {
    const secret = "sk-segredo-1234567890";
    const { url } = await start(() => ({
      status: 401,
      json: { error: { message: `chave inválida: ${secret}` } },
    }));
    const provider: ProviderRecord = {
      id: "p",
      workspaceId: "w",
      kind: "openai_compatible",
      baseUrl: url,
      secret,
    };
    const e = createEmbedder(
      { kind: "provider", provider, model: "m" },
      { nodeEnv: "development", ollamaUrl: "http://127.0.0.1:1/v1" },
    );
    const err = await e.embed(["oi"]).catch((x: unknown) => x);
    expect(err).toBeInstanceOf(EmbeddingError);
    expect((err as EmbeddingError).code).toBe("indisponivel");
    expect(JSON.stringify(err)).not.toContain(secret);
    expect((err as EmbeddingError).message).not.toContain(secret);
    expect(String((err as EmbeddingError).stack)).not.toContain(secret);
  });

  it("rede fora do ar → indisponivel", async () => {
    const e = createEmbedder(ollama(), {
      nodeEnv: "development",
      ollamaUrl: "http://127.0.0.1:1/v1",
    });
    await expect(e.embed(["oi"])).rejects.toMatchObject({ code: "indisponivel" });
  });

  it("70 textos → 3 chamadas (lotes de 32), na ordem", async () => {
    const { url, calls } = await start(vectors(1024));
    const e = createEmbedder(ollama(), { nodeEnv: "development", ollamaUrl: url });
    const texts = Array.from({ length: 70 }, (_, i) => `texto ${i}`);
    const out = await e.embed(texts);
    expect(out).toHaveLength(70);
    expect(calls.map((c) => c.input.length)).toEqual([32, 32, 6]);
    expect(calls.flatMap((c) => c.input)).toEqual(texts);
  });
});
