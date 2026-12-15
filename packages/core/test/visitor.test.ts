import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { isAllowedPublicOrigin, isVisitorToken, visitorExternalId } from "../src/index.ts";

const WEB = "http://localhost:3000";

describe("visitorExternalId (R-M)", () => {
  it("é o sha256 do token em hex e nunca contém o token", () => {
    const token = "token-do-visitante-0123456789";
    const id = visitorExternalId(token);
    expect(id).toBe(createHash("sha256").update(token).digest("hex"));
    expect(id).toMatch(/^[0-9a-f]{64}$/);
    expect(id).not.toContain(token);
    expect(visitorExternalId(token)).toBe(id);
    expect(visitorExternalId(`${token}x`)).not.toBe(id);
  });

  it("isVisitorToken aceita só texto base64url de 16 a 128 caracteres", () => {
    expect(isVisitorToken("a".repeat(16))).toBe(true);
    expect(isVisitorToken("Ab0_-".repeat(10))).toBe(true);
    expect(isVisitorToken("a".repeat(15))).toBe(false);
    expect(isVisitorToken("a".repeat(129))).toBe(false);
    expect(isVisitorToken("tem espaço no meio!!")).toBe(false);
    expect(isVisitorToken(1234567890123456)).toBe(false);
    expect(isVisitorToken(undefined)).toBe(false);
  });
});

describe("isAllowedPublicOrigin (R-N)", () => {
  const widget = (allowedDomains: string[] | undefined, origin: string | undefined) =>
    isAllowedPublicOrigin({ origin, channel: "widget", allowedDomains, webUrl: WEB });

  it("widget: host do Origin na lista, sem diferenciar maiúscula e com porta", () => {
    const list = ["Loja.Exemplo.com.br", "https://app.exemplo.com", "dev.exemplo.com:8080"];
    expect(widget(list, "https://loja.exemplo.com.br")).toBe(true);
    expect(widget(list, "http://LOJA.exemplo.com.br")).toBe(true);
    expect(widget(list, "https://app.exemplo.com")).toBe(true);
    expect(widget(list, "http://dev.exemplo.com:8080")).toBe(true);
    expect(widget(list, "http://dev.exemplo.com:9090")).toBe(false);
    expect(widget(list, "http://dev.exemplo.com")).toBe(false);
    expect(widget(list, "https://outra.com")).toBe(false);
    expect(widget(list, "https://loja.exemplo.com.br.atacante.com")).toBe(false);
    expect(widget(list, "https://sub.loja.exemplo.com.br")).toBe(false);
  });

  it("widget com domínios não aceita o WEB_URL se ele não estiver na lista", () => {
    expect(widget(["loja.exemplo.com.br"], WEB)).toBe(false);
  });

  it("widget sem domínios cadastrados só aceita o WEB_URL", () => {
    expect(widget(undefined, WEB)).toBe(true);
    expect(widget([], WEB)).toBe(true);
    expect(widget([], "https://loja.exemplo.com.br")).toBe(false);
  });

  it("página pública só aceita o WEB_URL", () => {
    const page = (origin: string | undefined) =>
      isAllowedPublicOrigin({
        origin,
        channel: "pagina_publica",
        allowedDomains: ["loja.exemplo.com.br"],
        webUrl: WEB,
      });
    expect(page(WEB)).toBe(true);
    expect(page("http://LOCALHOST:3000")).toBe(true);
    expect(page("https://loja.exemplo.com.br")).toBe(false);
    expect(page("http://localhost:3001")).toBe(false);
  });

  it("sem Origin, Origin inválido ou canal sem visitante → recusa", () => {
    expect(widget([], undefined)).toBe(false);
    expect(widget([], "null")).toBe(false);
    expect(widget(["loja.exemplo.com.br"], "nada disso")).toBe(false);
    expect(
      isAllowedPublicOrigin({
        origin: WEB,
        channel: "whatsapp_qr",
        allowedDomains: [],
        webUrl: WEB,
      }),
    ).toBe(false);
  });
});
