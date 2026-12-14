import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { aiProviders, eq, scoped, sql } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { FastifyInstance, InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cookieHeader, login, owner, useTestServer } from "./helpers.ts";

const SECRET = "sk-live-abcdef";
const SECRET2 = "sk-live-zyxwvu";

// Servidor HTTP falso no formato OpenAI (`GET /v1/models`).
let handler: (req: IncomingMessage, res: ServerResponse) => void;
let hits = 0;
let upstream: Server;
let upstreamUrl: string;
beforeAll(async () => {
  upstream = createServer((req, res) => {
    hits++;
    handler(req, res);
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`;
});
afterAll(() => new Promise<void>((r) => upstream.close(() => r())));

const okModels = (ids: string[]) => (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ data: ids.map((id) => ({ id })) }));
};

/** Dono criado e logado; devolve um `inject` já com o cookie. */
function useOwner(s: ReturnType<typeof useTestServer>, headers: Record<string, string> = {}) {
  let cookie = "";
  let workspaceId = "";
  beforeAll(async () => {
    const setup = await s.app().inject({
      method: "POST",
      url: "/api/setup",
      headers,
      payload: owner,
    });
    workspaceId = setup.json().workspace.id;
    cookie = cookieHeader((await login(s.app())).headers["set-cookie"]);
  });
  return {
    workspaceId: () => workspaceId,
    req: (app: FastifyInstance, opts: InjectOptions) =>
      app.inject({ ...opts, headers: { ...opts.headers, cookie } }),
  };
}

const s = useTestServer();
const o = useOwner(s);
const req = (opts: InjectOptions) => o.req(s.app(), opts);

describe("provedores: segredo nunca sai", () => {
  let id = "";

  it("POST cria com secretPreview e sem o segredo em nenhum campo", async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "openrouter", name: "OpenRouter", secret: SECRET },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    id = body.id;
    expect(body).toMatchObject({
      kind: "openrouter",
      name: "OpenRouter",
      baseUrl: null,
      secretPreview: "••••cdef",
      status: "unknown",
    });
    expect(body).not.toHaveProperty("secretEnc");
    expect(res.body).not.toContain(SECRET);

    const [row] = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    expect(row?.secretEnc).toBeTruthy();
    expect(row?.secretEnc).not.toContain(SECRET);
    expect(row?.secretLast4).toBe("cdef");
  });

  it("GET lista com secretPreview, sem o segredo; log também não tem", async () => {
    const res = await req({ method: "GET", url: "/api/providers" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([expect.objectContaining({ id, secretPreview: "••••cdef" })]);
    expect(res.body).not.toContain(SECRET);
    expect(s.logs.text).not.toContain(SECRET);
    expect(s.logs.text).not.toContain("abcdef");
  });

  it("PATCH sem secret mantém o segredo", async () => {
    const before = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { name: "OR renomeado" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ name: "OR renomeado", secretPreview: "••••cdef" });
    const after = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    expect(after[0]?.secretEnc).toBe(before[0]?.secretEnc);
  });

  it("PATCH com secret troca (recriptografa)", async () => {
    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { secret: SECRET2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().secretPreview).toBe("••••xwvu");
    expect(res.body).not.toContain(SECRET2);
    const [row] = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    expect(row?.secretLast4).toBe("xwvu");
  });

  it("corpo inválido → 400 (kind desconhecido, baseUrl não-http, compatible sem baseUrl)", async () => {
    for (const payload of [
      { kind: "nope", name: "x" },
      { kind: "openai", name: "x", baseUrl: "ftp://x" },
      { kind: "openai_compatible", name: "x" },
      { kind: "openai", name: "" },
    ]) {
      const res = await req({ method: "POST", url: "/api/providers", payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("GET /:id devolve o provedor sem o segredo", async () => {
    const res = await req({ method: "GET", url: `/api/providers/${id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id, secretPreview: "••••xwvu" });
    expect(res.body).not.toContain(SECRET2);
  });

  it("id que não é UUID → 404", async () => {
    const res = await req({ method: "GET", url: "/api/providers/nao-e-uuid/models" });
    expect(res.statusCode).toBe(404);
  });

  it("sem sessão → 401", async () => {
    const res = await s.app().inject({ method: "GET", url: "/api/providers" });
    expect(res.statusCode).toBe(401);
  });
});

describe("teste de conexão e modelos", () => {
  let id = "";

  beforeAll(async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "openai_compatible", name: "Local", baseUrl: upstreamUrl, secret: SECRET },
    });
    id = res.json().id;
  });

  it("POST /:id/test com erro → grava status error e last_error sem o segredo", async () => {
    handler = (_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${SECRET}` } }));
    };
    const res = await req({ method: "POST", url: `/api/providers/${id}/test` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: false });
    expect(res.json().error).toContain("401");
    expect(res.body).not.toContain(SECRET);

    const [row] = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    expect(row?.status).toBe("error");
    expect(row?.lastError).toContain("401");
    expect(row?.lastError).not.toContain(SECRET);
    expect(row?.lastError).not.toContain("abcdef");
    expect(s.logs.text).not.toContain(SECRET);
  });

  it("POST /:id/test com sucesso → status ok e last_error limpo", async () => {
    handler = okModels(["m1"]);
    const res = await req({ method: "POST", url: `/api/providers/${id}/test` });
    expect(res.json()).toMatchObject({ ok: true, provider: { status: "ok", lastError: null } });
  });

  it("GET /:id/models: busca, depois usa o cache, ?refresh=1 renova", async () => {
    handler = okModels(["m1", "m2"]);
    hits = 0;
    const first = await req({ method: "GET", url: `/api/providers/${id}/models` });
    expect(first.statusCode).toBe(200);
    expect(first.json().models.map((m: { id: string }) => m.id)).toEqual(["m1", "m2"]);
    expect(hits).toBe(1);

    handler = okModels(["m3"]);
    const cached = await req({ method: "GET", url: `/api/providers/${id}/models` });
    expect(cached.json().models.map((m: { id: string }) => m.id)).toEqual(["m1", "m2"]);
    expect(hits).toBe(1);

    const refreshed = await req({ method: "GET", url: `/api/providers/${id}/models?refresh=1` });
    expect(refreshed.json().models.map((m: { id: string }) => m.id)).toEqual(["m3"]);
    expect(hits).toBe(2);
  });

  it("GET /:id/models com cache de mais de 24 h renova sozinho", async () => {
    await s.db().execute(sql`update ai_models_cache set fetched_at = now() - interval '25 hours'`);
    handler = okModels(["m4"]);
    hits = 0;
    const res = await req({ method: "GET", url: `/api/providers/${id}/models` });
    expect(res.json().models.map((m: { id: string }) => m.id)).toEqual(["m4"]);
    expect(hits).toBe(1);
  });

  it("GET /:id/models com provedor falhando → 502 sem o segredo", async () => {
    handler = (_req, res) => {
      res.writeHead(500).end(`boom ${SECRET}`);
    };
    const res = await req({ method: "GET", url: `/api/providers/${id}/models?refresh=1` });
    expect(res.statusCode).toBe(502);
    expect(res.body).not.toContain(SECRET);
  });

  it("DELETE remove → 204 e some da lista", async () => {
    const res = await req({ method: "DELETE", url: `/api/providers/${id}` });
    expect(res.statusCode).toBe(204);
    const list = await req({ method: "GET", url: "/api/providers" });
    expect(list.json().map((p: { id: string }) => p.id)).not.toContain(id);
  });
});

describe("isolamento entre workspaces", () => {
  let foreignId = "";

  beforeAll(async () => {
    const other = await makeWorkspace(s.db(), "Outro");
    const p = await scoped(s.db(), other.id).providers.insert({
      kind: "openai_compatible",
      name: "Alheio",
      baseUrl: upstreamUrl,
    });
    foreignId = p.id;
  });

  it("provedor de outro workspace → 404 em GET/PATCH/DELETE/test/models", async () => {
    handler = okModels(["x"]);
    hits = 0;
    const calls: InjectOptions[] = [
      { method: "GET", url: `/api/providers/${foreignId}` },
      { method: "PATCH", url: `/api/providers/${foreignId}`, payload: { name: "meu" } },
      { method: "POST", url: `/api/providers/${foreignId}/test` },
      { method: "GET", url: `/api/providers/${foreignId}/models` },
      { method: "DELETE", url: `/api/providers/${foreignId}` },
    ];
    for (const c of calls) {
      const res = await req(c);
      expect(res.statusCode, `${c.method} ${c.url}`).toBe(404);
      expect(res.body).not.toContain("Alheio");
    }
    const list = await req({ method: "GET", url: "/api/providers" });
    expect(list.json().map((p: { id: string }) => p.id)).not.toContain(foreignId);
    expect(hits).toBe(0);
    const [row] = await s.db().select().from(aiProviders).where(eq(aiProviders.id, foreignId));
    expect(row?.name).toBe("Alheio");
  });
});

describe("fake", () => {
  it("em NODE_ENV=test é aceito", async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "fake", name: "Fake" },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().secretPreview).toBeNull();
  });
});
