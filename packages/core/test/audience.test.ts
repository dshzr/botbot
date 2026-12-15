import { describe, expect, it } from "vitest";
import { audienceAllows, normalizeE164 } from "../src/index.ts";

const base = {
  audience: "todos" as const,
  allowList: [] as string[],
  blockList: [] as string[],
  phone: "+5511988887777" as string | null,
  isSavedContact: false,
};

describe("normalizeE164", () => {
  it("tira espaços, traços e parênteses e põe o +", () => {
    expect(normalizeE164("+55 (11) 98888-7777")).toBe("+5511988887777");
    expect(normalizeE164("5511988887777")).toBe("+5511988887777");
  });
  it("recusa o que não é número de telefone", () => {
    expect(normalizeE164("")).toBeNull();
    expect(normalizeE164("123")).toBeNull();
    expect(normalizeE164("+0123456789")).toBeNull();
    expect(normalizeE164("1234567890123456")).toBeNull();
    expect(normalizeE164(null)).toBeNull();
  });
});

describe("audienceAllows", () => {
  it("todos (padrão) atende qualquer número, salvo ou não, e também sem número", () => {
    expect(audienceAllows(base)).toBe(true);
    expect(audienceAllows({ ...base, isSavedContact: true })).toBe(true);
    expect(audienceAllows({ ...base, phone: null })).toBe(true);
    expect(audienceAllows({ ...base, audience: undefined })).toBe(true);
  });

  it("fora_dos_contatos não atende quem está salvo na agenda", () => {
    const a = { ...base, audience: "fora_dos_contatos" as const };
    expect(audienceAllows({ ...a, isSavedContact: true })).toBe(false);
    expect(audienceAllows({ ...a, isSavedContact: false })).toBe(true);
  });

  it("lista só atende os números cadastrados, comparando em E.164 normalizado", () => {
    const a = { ...base, audience: "lista" as const, allowList: ["+55 11 98888-7777"] };
    expect(audienceAllows(a)).toBe(true);
    expect(audienceAllows({ ...a, phone: "+5511900000000" })).toBe(false);
    expect(audienceAllows({ ...a, phone: null })).toBe(false);
    expect(audienceAllows({ ...a, allowList: [] })).toBe(false);
  });

  it("bloqueados vale sempre, acima de todos, da agenda e da lista de permitidos", () => {
    const blockList = ["5511988887777"];
    expect(audienceAllows({ ...base, blockList })).toBe(false);
    expect(
      audienceAllows({ ...base, audience: "fora_dos_contatos", blockList, isSavedContact: false }),
    ).toBe(false);
    expect(
      audienceAllows({ ...base, audience: "lista", allowList: ["+5511988887777"], blockList }),
    ).toBe(false);
  });

  it("entrada inválida na lista não casa com nada", () => {
    expect(audienceAllows({ ...base, blockList: ["abc", ""] })).toBe(true);
    expect(audienceAllows({ ...base, audience: "lista", allowList: ["abc"] })).toBe(false);
  });

  it("listas ausentes contam como vazias", () => {
    expect(audienceAllows({ ...base, allowList: undefined, blockList: undefined })).toBe(true);
  });
});
