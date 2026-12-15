import { describe, expect, it } from "vitest";
import {
  hostAllowed,
  renderJsonBody,
  renderUrlTemplate,
  TemplateVariableError,
} from "../src/index.ts";

describe("renderUrlTemplate", () => {
  it("codifica cada variável com encodeURIComponent", () => {
    expect(
      renderUrlTemplate("https://api.exemplo.com/pedidos/{{pedido}}", { pedido: "12/34 ?x" }),
    ).toBe("https://api.exemplo.com/pedidos/12%2F34%20%3Fx");
    expect(
      renderUrlTemplate("https://api.exemplo.com/busca?q={{q}}&n={{n}}", { q: "a&b=c#d", n: 3 }),
    ).toBe("https://api.exemplo.com/busca?q=a%26b%3Dc%23d&n=3");
  });

  it("variável ausente → TemplateVariableError com o nome", () => {
    const err = (() => {
      try {
        renderUrlTemplate("https://x.com/{{a}}/{{b}}", { a: 1 });
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(TemplateVariableError);
    expect((err as Error).message).toContain("b");
  });
});

describe("renderJsonBody", () => {
  it("valor inteiro vira valor JSON tipado; dentro de texto é interpolado; resultado é JSON válido", () => {
    const text = renderJsonBody(
      {
        pedido: "{{pedido}}",
        qtd: "{{qtd}}",
        itens: ["{{itens}}", "fixo"],
        obs: "Cliente diz: {{obs}}",
        aninhado: { ativo: "{{ativo}}", nada: null, n: 2 },
      },
      {
        pedido: 'A"1\n2',
        qtd: 3,
        itens: [{ sku: "x" }],
        obs: 'disse "oi"\ne saiu',
        ativo: false,
      },
    );
    expect(JSON.parse(text)).toEqual({
      pedido: 'A"1\n2',
      qtd: 3,
      itens: [[{ sku: "x" }], "fixo"],
      obs: 'Cliente diz: disse "oi"\ne saiu',
      aninhado: { ativo: false, nada: null, n: 2 },
    });
  });

  it("variável ausente no corpo → erro", () => {
    expect(() => renderJsonBody({ a: "{{falta}}" }, {})).toThrow(TemplateVariableError);
  });

  it("chaves do objeto não são interpretadas como variável (só valores)", () => {
    expect(JSON.parse(renderJsonBody({ "{{x}}": 1 }, { x: "y" }))).toEqual({ "{{x}}": 1 });
  });
});

describe("hostAllowed", () => {
  it("exato sem diferenciar maiúsculas; *.dominio cobre só subdomínios", () => {
    expect(hostAllowed("API.Exemplo.com", ["api.exemplo.com"])).toBe(true);
    expect(hostAllowed("api.exemplo.com.", ["api.exemplo.com"])).toBe(true);
    expect(hostAllowed("outra.exemplo.com", ["api.exemplo.com"])).toBe(false);
    expect(hostAllowed("a.exemplo.com", ["*.exemplo.com"])).toBe(true);
    expect(hostAllowed("a.b.exemplo.com", ["*.exemplo.com"])).toBe(true);
    expect(hostAllowed("exemplo.com", ["*.exemplo.com"])).toBe(false);
    expect(hostAllowed("malexemplo.com", ["*.exemplo.com"])).toBe(false);
    expect(hostAllowed("exemplo.com.evil.io", ["*.exemplo.com", "exemplo.com"])).toBe(false);
    expect(hostAllowed("x.com", [])).toBe(false);
  });
});
