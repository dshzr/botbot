import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, errorMessage, invalidFields, navigation } from "./api";

type Call = { url: string; init: RequestInit };

function fakeFetch(res: Response | Error) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    if (res instanceof Error) throw res;
    return res;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => vi.restoreAllMocks());

describe("apiFetch", () => {
  it("envia JSON com cookie (credentials: include) e devolve o corpo", async () => {
    const f = fakeFetch(json(201, { id: "p1" }));
    const out = await apiFetch<{ id: string }>(
      "/api/providers",
      { method: "POST", body: { name: "x" } },
      f.fn,
    );
    expect(out).toEqual({ id: "p1" });
    const [call] = f.calls;
    expect(call?.url).toBe("/api/providers");
    expect(call?.init.credentials).toBe("include");
    expect(call?.init.body).toBe('{"name":"x"}');
    expect(new Headers(call?.init.headers).get("content-type")).toBe("application/json");
  });

  it("204 → undefined", async () => {
    const f = fakeFetch(new Response(null, { status: 204 }));
    await expect(apiFetch("/api/providers/1", { method: "DELETE" }, f.fn)).resolves.toBeUndefined();
  });

  it("erro da API vira ApiError { status, code } com o corpo", async () => {
    const body = { error: "invalid_body", fields: ["name", "secret"] };
    const f = fakeFetch(json(400, body));
    const err = await apiFetch("/api/providers", {}, f.fn).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 400, code: "invalid_body", body });
    expect(invalidFields(err)).toEqual(["name", "secret"]);
  });

  it("código do Better Auth (`code`) e issues do Zod", async () => {
    const f = fakeFetch(json(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "x" }));
    const err = await apiFetch(
      "/api/auth/sign-in/email",
      { method: "POST", body: {}, redirectOn401: false },
      f.fn,
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(errorMessage(err)).toBe("E-mail ou senha incorretos.");

    const issues = new ApiError(400, "invalid_body", { issues: [{ path: "timezone" }] });
    expect(invalidFields(issues)).toEqual(["timezone"]);
  });

  it("sem corpo JSON → http_<status>; 5xx e 429 têm mensagem própria", async () => {
    const f = fakeFetch(new Response("<html>bad gateway</html>", { status: 502 }));
    const err = await apiFetch("/api/x", {}, f.fn).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 502, code: "http_502" });
    expect(errorMessage(err)).toBe("O servidor falhou. Tente de novo em instantes.");
    expect(errorMessage(new ApiError(429, "http_429"))).toMatch(/Muitas tentativas/);
  });

  it("falha de rede → ApiError status 0 network_error", async () => {
    const f = fakeFetch(new TypeError("fetch failed"));
    const err = await apiFetch("/api/me", {}, f.fn).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 0, code: "network_error" });
    expect(errorMessage(err)).toBe("Sem conexão com o servidor.");
  });

  it("401 manda para /entrar, a não ser que redirectOn401 seja false", async () => {
    const toLogin = vi.spyOn(navigation, "toLogin").mockImplementation(() => {});
    await apiFetch("/api/me", {}, fakeFetch(json(401, { error: "unauthorized" })).fn).catch(
      () => {},
    );
    expect(toLogin).toHaveBeenCalledTimes(1);
    await apiFetch(
      "/api/me",
      { redirectOn401: false },
      fakeFetch(json(401, { error: "unauthorized" })).fn,
    ).catch(() => {});
    expect(toLogin).toHaveBeenCalledTimes(1);
  });

  it("recusa caminho fora de /api/ (inclusive URL absoluta) sem chamar o fetch", async () => {
    for (const path of [
      "https://evil.example/api/me",
      "//evil.example/api/me",
      "/apix",
      "api/me",
    ]) {
      const f = fakeFetch(json(200, {}));
      await expect(apiFetch(path, {}, f.fn)).rejects.toThrow(/\/api\//);
      expect(f.calls).toHaveLength(0);
    }
  });

  it("erro desconhecido usa o texto padrão", () => {
    expect(errorMessage(new Error("x"), "padrão")).toBe("padrão");
    expect(errorMessage(new ApiError(418, "teapot"), "padrão")).toBe("padrão");
  });
});
