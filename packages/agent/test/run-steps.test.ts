import { describe, expect, it } from "vitest";
import { MAX_STEP_CHARS, MAX_STORED_STEPS, sanitizeSteps, type TurnStep } from "../src/index.ts";

const step = (over: Partial<TurnStep> = {}): TurnStep => ({
  type: "tool_call",
  name: "buscar_faq",
  input: { pergunta: "horário" },
  output: { resposta: "das 9 às 18" },
  error: null,
  ms: 12.7,
  ...over,
});

describe("sanitizeSteps (passos gravados no agent_runs)", () => {
  it("mantém o formato do passo com entrada e saída em texto JSON", () => {
    expect(sanitizeSteps([step()], [])).toEqual([
      {
        type: "tool_call",
        name: "buscar_faq",
        input: '{"pergunta":"horário"}',
        output: '{"resposta":"das 9 às 18"}',
        error: null,
        ms: 13,
      },
    ]);
    expect(sanitizeSteps([step({ input: "texto", output: null })], [])[0]).toMatchObject({
      input: "texto",
      output: null,
    });
  });

  it(`corta entrada, saída e erro em ${MAX_STEP_CHARS} caracteres com [cortado]`, () => {
    const big = "a b ".repeat(1500);
    const [s] = sanitizeSteps([step({ input: big, output: { big }, error: big })], []);
    for (const field of [s?.input, s?.output, s?.error]) {
      expect(field?.endsWith("[cortado]")).toBe(true);
      expect(field?.length).toBe(MAX_STEP_CHARS + "[cortado]".length);
    }
    const [small] = sanitizeSteps([step({ input: "x".repeat(10) })], []);
    expect(small?.input).not.toContain("[cortado]");
  });

  it(`guarda no máximo ${MAX_STORED_STEPS} passos`, () => {
    const many = Array.from({ length: 80 }, (_, i) => step({ name: `f${i}` }));
    const out = sanitizeSteps(many, []);
    expect(out).toHaveLength(MAX_STORED_STEPS);
    expect(out[0]?.name).toBe("f0");
  });

  it("nunca grava segredo: chaves sensíveis, cabeçalhos, Bearer e o segredo do provedor", () => {
    const providerSecret = "provider-secret-0123456789abcdef";
    const [s] = sanitizeSteps(
      [
        step({
          input: {
            url: "https://api.exemplo.com/v1",
            headers: { "x-custom": "cabecalho-escondido" },
            apiKey: "chave-escondida-1",
            nested: [{ Authorization: "Basic chave-escondida-2", password: "senha123" }],
            texto: `use ${providerSecret} por favor`,
          },
          output: "Bearer token-escondido-3 e sk-abcdef1234567890",
          error: `falhou com ${providerSecret}`,
        }),
      ],
      [providerSecret, null],
    );
    const all = JSON.stringify(s);
    for (const secret of [
      "cabecalho-escondido",
      "chave-escondida-1",
      "chave-escondida-2",
      "senha123",
      providerSecret,
      "token-escondido-3",
      "sk-abcdef1234567890",
    ]) {
      expect(all).not.toContain(secret);
    }
    expect(s?.input).toContain("api.exemplo.com");
  });

  it("entrada que não vira JSON (ciclo) não quebra", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const [s] = sanitizeSteps([step({ input: cyclic })], []);
    expect(typeof s?.input).toBe("string");
  });
});
