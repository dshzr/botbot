import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { aiProviders, eq, scoped, sql } from "@botbot/db";
import { makeWorkspace } from "@botbot/db/testing";
import type { InjectOptions } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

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
    expect(res.json()).toEqual({ error: "provider_error", message: "HTTP 500" });
    expect(res.body).not.toContain("boom");
  });

  it("DELETE remove → 204 e some da lista", async () => {
    const res = await req({ method: "DELETE", url: `/api/providers/${id}` });
    expect(res.statusCode).toBe(204);
    const list = await req({ method: "GET", url: "/api/providers" });
    expect(list.json().map((p: { id: string }) => p.id)).not.toContain(id);
  });
});

describe("baseUrl: troca exige chave, endereços bloqueados e cache", () => {
  let id = "";
  const v2 = () => upstreamUrl.replace(/\/v1$/, "/v2");
  const cacheRow = async () =>
    (await s.db().execute(sql`select provider_id from ai_models_cache where provider_id = ${id}`))
      .length;

  beforeAll(async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "openai_compatible", name: "Troca", baseUrl: upstreamUrl, secret: SECRET },
    });
    id = res.json().id;
  });

  it("PATCH muda baseUrl sem secret → 400 secret_required_on_baseurl_change", async () => {
    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { baseUrl: v2() },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "secret_required_on_baseurl_change" });
    const [row] = await s.db().select().from(aiProviders).where(eq(aiProviders.id, id));
    expect(row?.baseUrl).toBe(upstreamUrl);
  });

  it("PATCH com o mesmo baseUrl (só barra final diferente) sem secret → 200", async () => {
    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { baseUrl: `${upstreamUrl}/`, name: "Troca 2" },
    });
    expect(res.statusCode).toBe(200);
  });

  it("PATCH baseUrl + secret juntos → 200 e o cache de modelos é apagado", async () => {
    handler = okModels(["antes"]);
    await req({ method: "GET", url: `/api/providers/${id}/models` });
    expect(await cacheRow()).toBe(1);

    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { baseUrl: v2(), secret: SECRET2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      baseUrl: v2(),
      secretPreview: "••••xwvu",
      status: "unknown",
    });
    expect(await cacheRow()).toBe(0);

    handler = okModels(["depois"]);
    const models = await req({ method: "GET", url: `/api/providers/${id}/models` });
    expect(models.json().models.map((m: { id: string }) => m.id)).toEqual(["depois"]);
  });

  it("PATCH só do secret também apaga o cache", async () => {
    expect(await cacheRow()).toBe(1);
    const res = await req({
      method: "PATCH",
      url: `/api/providers/${id}`,
      payload: { secret: SECRET },
    });
    expect(res.statusCode).toBe(200);
    expect(await cacheRow()).toBe(0);
  });

  it("PATCH só do nome mantém o cache", async () => {
    handler = okModels(["m"]);
    await req({ method: "GET", url: `/api/providers/${id}/models` });
    await req({ method: "PATCH", url: `/api/providers/${id}`, payload: { name: "Outro nome" } });
    expect(await cacheRow()).toBe(1);
  });

  it("link-local e metadados → 400 base_url_not_allowed (POST e PATCH)", async () => {
    for (const baseUrl of [
      "http://169.254.169.254/latest",
      "http://[fe80::1]/v1",
      "http://[::ffff:169.254.169.254]/v1",
      "http://metadata.google.internal/v1",
    ]) {
      const post = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "openai_compatible", name: "x", baseUrl, secret: SECRET },
      });
      expect(post.statusCode, baseUrl).toBe(400);
      expect(post.json()).toEqual({ error: "base_url_not_allowed" });
      const patch = await req({
        method: "PATCH",
        url: `/api/providers/${id}`,
        payload: { baseUrl, secret: SECRET },
      });
      expect(patch.statusCode, baseUrl).toBe(400);
      expect(patch.json()).toEqual({ error: "base_url_not_allowed" });
    }
  });

  it("loopback e rede privada continuam permitidos", async () => {
    for (const baseUrl of ["http://127.0.0.1:11434/v1", "http://10.0.0.5:11434/v1"]) {
      const res = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "openai_compatible", name: "Ollama", baseUrl },
      });
      expect(res.statusCode, baseUrl).toBe(201);
    }
  });

  it("baseUrl com usuário/senha, query ou fragmento → 400 invalid_body", async () => {
    for (const baseUrl of [
      "http://user:pass@127.0.0.1/v1",
      "http://user@127.0.0.1/v1",
      "http://127.0.0.1/v1?x=1",
      "http://127.0.0.1/v1?",
      "http://127.0.0.1/v1#frag",
    ]) {
      const res = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "openai_compatible", name: "x", baseUrl },
      });
      expect(res.statusCode, baseUrl).toBe(400);
      expect(res.json().error, baseUrl).toBe("invalid_body");
    }
  });

  it("baseUrl que não é URL → 400 invalid_body (POST e PATCH), não 500", async () => {
    for (const baseUrl of ["nao-e-url", "http://", "://x"]) {
      const post = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "openai_compatible", name: "x", baseUrl },
      });
      expect(post.statusCode, baseUrl).toBe(400);
      expect(post.json().error, baseUrl).toBe("invalid_body");
      const patch = await req({
        method: "PATCH",
        url: `/api/providers/${id}`,
        payload: { baseUrl, secret: SECRET },
      });
      expect(patch.statusCode, baseUrl).toBe(400);
      expect(patch.json().error, baseUrl).toBe("invalid_body");
    }
  });

  it("metadados Alibaba/Oracle e 0.0.0.0 → 400 base_url_not_allowed", async () => {
    for (const baseUrl of [
      "http://100.100.100.200/v1",
      "http://192.0.0.192/v1",
      "http://0.0.0.0:11434/v1",
    ]) {
      const res = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "openai_compatible", name: "x", baseUrl },
      });
      expect(res.statusCode, baseUrl).toBe(400);
      expect(res.json()).toEqual({ error: "base_url_not_allowed" });
    }
  });

  it("JSON malformado → 400 invalid_json sem ecoar o corpo", async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      headers: { "content-type": "application/json" },
      payload: `{"secret": "${SECRET}", oops`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_json" });
    expect(res.body).not.toContain(SECRET);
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

describe("provedores de assinatura", () => {
  it("cria sem segredo nem baseUrl; recusa secret/baseUrl com 400 campo_nao_permitido", async () => {
    for (const extra of [{ secret: "abc" }, { baseUrl: "https://x.example.com" }]) {
      const res = await req({
        method: "POST",
        url: "/api/providers",
        payload: { kind: "claude_subscription", name: "Claude", ...extra },
      });
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
      expect(res.json()).toMatchObject({ error: "campo_nao_permitido" });
    }
    const ok = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "claude_subscription", name: "Claude" },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ kind: "claude_subscription", secretPreview: null });

    const patch = await req({
      method: "PATCH",
      url: `/api/providers/${ok.json().id}`,
      payload: { secret: "abc" },
    });
    expect(patch.statusCode).toBe(400);
    expect(patch.json()).toMatchObject({ error: "campo_nao_permitido" });
  });

  it("segundo provedor do mesmo tipo de assinatura → 409", async () => {
    const res = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "claude_subscription", name: "Outro" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "assinatura_ja_existe" });
    const other = await req({
      method: "POST",
      url: "/api/providers",
      payload: { kind: "chatgpt_subscription", name: "ChatGPT" },
    });
    expect(other.statusCode).toBe(201);
  });
});
