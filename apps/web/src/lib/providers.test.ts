import { describe, expect, it } from "vitest";
import { ApiError, errorMessage } from "./api";
import { buildProviderPatch, type Provider } from "./providers";

const base: Provider = {
  id: "p1",
  kind: "openrouter",
  name: "Meu OpenRouter",
  baseUrl: null,
  secretPreview: "••••1234",
  status: "ok",
  lastError: null,
  createdAt: "2026-12-14T00:00:00Z",
  updatedAt: "2026-12-14T00:00:00Z",
};
const compat: Provider = {
  ...base,
  kind: "openai_compatible",
  name: "Local",
  baseUrl: "http://localhost:11434/v1",
};

describe("buildProviderPatch (editar provedor)", () => {
  it("chave vazia mantém a atual: não manda `secret`", () => {
    expect(buildProviderPatch(base, { name: "Novo nome", baseUrl: "", secret: "  " })).toEqual({
      ok: true,
      body: { name: "Novo nome" },
    });
  });

  it("chave digitada substitui a atual", () => {
    expect(buildProviderPatch(base, { name: base.name, baseUrl: "", secret: " sk-nova " })).toEqual(
      {
        ok: true,
        body: { secret: "sk-nova" },
      },
    );
  });

  it("tipos sem URL base nunca mandam baseUrl", () => {
    const r = buildProviderPatch(base, { name: base.name, baseUrl: "http://x", secret: "" });
    expect(r).toEqual({ ok: true, body: {} });
  });

  it("mesma URL base (barra final ignorada) → não conta como troca", () => {
    const r = buildProviderPatch(compat, {
      name: compat.name,
      baseUrl: "http://localhost:11434/v1/",
      secret: "",
    });
    expect(r).toEqual({ ok: true, body: {} });
  });

  it("trocar a URL base com chave guardada e campo vazio → pede a chave de novo", () => {
    const r = buildProviderPatch(compat, {
      name: compat.name,
      baseUrl: "http://outro:8000/v1",
      secret: "",
    });
    expect(r).toEqual({ ok: false, error: "secret_required_on_baseurl_change" });
  });

  it("trocar a URL base com chave nova → manda as duas", () => {
    const r = buildProviderPatch(compat, {
      name: compat.name,
      baseUrl: "http://outro:8000/v1",
      secret: "k-nova",
    });
    expect(r).toEqual({ ok: true, body: { baseUrl: "http://outro:8000/v1", secret: "k-nova" } });
  });

  it("servidor sem chave: trocar a URL base manda `secret: null` (continua sem chave)", () => {
    const r = buildProviderPatch(
      { ...compat, secretPreview: null },
      { name: compat.name, baseUrl: "http://outro:8000/v1", secret: "" },
    );
    expect(r).toEqual({ ok: true, body: { baseUrl: "http://outro:8000/v1", secret: null } });
  });

  it("mensagem em português para secret_required_on_baseurl_change", () => {
    const msg = errorMessage(new ApiError(400, "secret_required_on_baseurl_change"));
    expect(msg).toMatch(/URL base/);
    expect(msg).toMatch(/chave/);
  });
});
