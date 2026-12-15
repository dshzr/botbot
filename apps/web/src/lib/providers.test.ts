import { describe, expect, it } from "vitest";
import { ApiError, errorMessage } from "./api";
import {
  buildProviderPatch,
  cliVersionLabel,
  isSubscriptionKind,
  loginErrorMessage,
  loginNeedsRestart,
  type Provider,
  providerOptionLabel,
  type SubscriptionInfo,
  subscriptionStatus,
} from "./providers";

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

const claudeSub: Provider = {
  ...base,
  id: "s1",
  kind: "claude_subscription",
  name: "Conta do Claude",
  secretPreview: null,
  status: "ok",
  account: "conta@example.com",
  cliVersion: "2.1.347 (Claude Code)",
  riskAcknowledgedAt: "2026-12-14T00:00:00Z",
};

const claudeInfo: SubscriptionInfo = {
  kind: "claude",
  providerId: "p9",
  status: "connected",
  account: "conta@example.com",
  cliVersion: "2.1.347 (Claude Code)",
  riskAcknowledgedAt: "2026-12-14T00:00:00Z",
  lastError: null,
};

describe("assinaturas (cartões da tela Provedores)", () => {
  it("reconhece os tipos de assinatura", () => {
    expect(isSubscriptionKind("claude_subscription")).toBe(true);
    expect(isSubscriptionKind("chatgpt_subscription")).toBe(true);
    expect(isSubscriptionKind("openrouter")).toBe(false);
  });

  it("status: carregando, sem info ou not_connected → Não conectada", () => {
    expect(subscriptionStatus(null)).toEqual({ tone: "off", label: "Não conectada", detail: null });
    expect(subscriptionStatus({ ...claudeInfo, status: "not_connected", account: null })).toEqual({
      tone: "off",
      label: "Não conectada",
      detail: null,
    });
  });

  it("status: conectada com conta (Claude) ou sem conta (ChatGPT)", () => {
    expect(subscriptionStatus(claudeInfo).label).toBe("Conectada como conta@example.com");
    expect(subscriptionStatus(claudeInfo).tone).toBe("ok");
    expect(subscriptionStatus({ ...claudeInfo, kind: "chatgpt", account: null }).label).toBe(
      "Conectada",
    );
  });

  it("status: erro mostra o último erro do banco", () => {
    expect(
      subscriptionStatus({
        ...claudeInfo,
        status: "error",
        lastError: "A conta do Claude não está conectada",
      }),
    ).toEqual({ tone: "error", label: "Erro", detail: "A conta do Claude não está conectada" });
  });

  it("versão do CLI: mostra a versão, 'Versão indisponível' quando null, nada enquanto carrega", () => {
    expect(cliVersionLabel(claudeInfo)).toBe("Versão do CLI 2.1.347 (Claude Code)");
    expect(cliVersionLabel({ ...claudeInfo, status: "not_connected", providerId: null })).toBe(
      "Versão do CLI 2.1.347 (Claude Code)",
    );
    expect(cliVersionLabel({ ...claudeInfo, cliVersion: null })).toBe("Versão indisponível");
    expect(cliVersionLabel(null)).toBeNull();
  });

  it("rótulo do provedor nos seletores marca a assinatura", () => {
    expect(providerOptionLabel(claudeSub)).toBe("Conta do Claude · Assinatura");
    expect(providerOptionLabel(base)).toBe("Meu OpenRouter");
  });
});

describe("loginErrorMessage (diálogo de login)", () => {
  it("409 login_encerrado: o login acabou, começar de novo", () => {
    const err = new ApiError(409, "login_encerrado");
    expect(loginErrorMessage(err)).toMatch(/terminou/);
    expect(loginNeedsRestart(err)).toBe(true);
  });

  it("502 login_indisponivel: usa a mensagem do servidor", () => {
    const err = new ApiError(502, "login_indisponivel", {
      error: "login_indisponivel",
      message: "Não foi possível iniciar o login. Tente de novo.",
    });
    expect(loginErrorMessage(err)).toBe("Não foi possível iniciar o login. Tente de novo.");
    expect(loginNeedsRestart(err)).toBe(true);
  });

  it("404: login substituído ou inexistente", () => {
    const err = new ApiError(404, "not_found");
    expect(loginErrorMessage(err)).toMatch(/substituído/);
    expect(loginNeedsRestart(err)).toBe(true);
  });

  it("400: código inválido, sem recomeçar", () => {
    const err = new ApiError(400, "invalid_body");
    expect(loginErrorMessage(err)).toMatch(/[Cc]ódigo inválido/);
    expect(loginNeedsRestart(err)).toBe(false);
  });

  it("409 aviso_de_risco_pendente e falha de rede", () => {
    expect(loginErrorMessage(new ApiError(409, "aviso_de_risco_pendente"))).toMatch(/aviso/);
    expect(loginErrorMessage(new ApiError(0, "network_error"))).toBe("Sem conexão com o servidor.");
  });
});
