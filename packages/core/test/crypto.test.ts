import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  last4,
  loadMasterKeys,
  type MasterKeys,
} from "../src/crypto.ts";

const mk = (): Buffer => randomBytes(32);
const keyId = (k: Buffer) => createHash("sha256").update(k).digest("hex").slice(0, 8);
const entry = (k: Buffer) => ({ id: keyId(k), key: k });
const K: MasterKeys = { current: entry(mk()) };
const K_OLD: MasterKeys = { current: entry(mk()) };
const K_NEW: MasterKeys = { current: entry(mk()) };

describe("encryptSecret/decryptSecret", () => {
  it("ida e volta", () => expect(decryptSecret(encryptSecret("sk-123", K), K)).toBe("sk-123"));
  it("ida e volta com unicode e vazio", () => {
    expect(decryptSecret(encryptSecret("çãõ 🔑", K), K)).toBe("çãõ 🔑");
    expect(decryptSecret(encryptSecret("", K), K)).toBe("");
  });
  it("IV muda a cada vez", () => expect(encryptSecret("x", K)).not.toBe(encryptSecret("x", K)));
  it("formato do blob", () => {
    const parts = encryptSecret("x", K).split(".");
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("v1");
    expect(parts[1]).toBe(K.current.id);
    expect(Buffer.from(parts[2] as string, "base64url")).toHaveLength(12);
    expect(Buffer.from(parts[3] as string, "base64url")).toHaveLength(16);
  });
  it("não contém o texto claro", () => {
    expect(encryptSecret("sk-segredo-longo", K)).not.toContain("sk-segredo");
  });
  it.each([
    ["ciphertext", 4],
    ["tag", 3],
    ["IV", 2],
  ])("bit invertido em %s falha", (_nome, idx) => {
    for (let i = 0; i < 50; i++) {
      const p = encryptSecret("x", K).split(".");
      const buf = Buffer.from(p[idx] as string, "base64url");
      buf[0] = (buf[0] as number) ^ 1;
      p[idx] = buf.toString("base64url");
      expect(() => decryptSecret(p.join("."), K)).toThrow();
    }
  });
  it("lê com a chave anterior após rotação", () => {
    const b = encryptSecret("x", K_OLD);
    expect(decryptSecret(b, { current: K_NEW.current, previous: [K_OLD.current] })).toBe("x");
  });
  it("criptografa sempre com a chave atual", () => {
    const keys = { current: K_NEW.current, previous: [K_OLD.current] };
    expect(encryptSecret("x", keys).split(".")[1]).toBe(K_NEW.current.id);
  });
  it("keyId desconhecido falha sem vazar segredo", () => {
    const b = encryptSecret("sk-topsecret", K_OLD);
    expect(() => decryptSecret(b, K_NEW)).toThrow(/chave/i);
    try {
      decryptSecret(b, K_NEW);
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("sk-topsecret");
      expect(String((e as Error).message)).not.toContain(b);
    }
  });
  it("prefixo de versão errado falha", () => {
    const b = encryptSecret("x", K).replace(/^v1/, "v2");
    expect(() => decryptSecret(b, K)).toThrow(/versão/i);
  });
  it("blob malformado falha", () => {
    expect(() => decryptSecret("", K)).toThrow();
    expect(() => decryptSecret("lixo", K)).toThrow();
    expect(() => decryptSecret(`v1.${K.current.id}.a.b`, K)).toThrow();
    expect(() => decryptSecret(`v1.${K.current.id}.a.b.c.d`, K)).toThrow();
    expect(() => decryptSecret(`v1.${K.current.id}.AA.AA.AA`, K)).toThrow();
  });
  it("rejeita chave que não tem 32 bytes ao criptografar", () => {
    expect(() =>
      encryptSecret("x", { current: { id: "abcd1234", key: Buffer.alloc(16) } }),
    ).toThrow();
  });
});

describe("last4", () => {
  it("retorna os 4 últimos", () => expect(last4("sk-abcdef")).toBe("cdef"));
  it("segredo curto não vaza inteiro além de 4", () => expect(last4("ab")).toBe("ab"));
});

describe("loadMasterKeys", () => {
  const b64 = (k: Buffer) => k.toString("base64");
  it("lê a chave atual e deriva o id do SHA-256", () => {
    const k = mk();
    const keys = loadMasterKeys({ BOTBOT_MASTER_KEY: b64(k) });
    expect(keys.current.key.equals(k)).toBe(true);
    expect(keys.current.id).toBe(keyId(k));
    expect(keys.current.id).toMatch(/^[0-9a-f]{8}$/);
    expect(keys.previous ?? []).toEqual([]);
  });
  it("lê várias chaves anteriores separadas por vírgula", () => {
    const [a, b] = [mk(), mk()];
    const keys = loadMasterKeys({
      BOTBOT_MASTER_KEY: b64(mk()),
      BOTBOT_MASTER_KEY_PREVIOUS: ` ${b64(a)} , ${b64(b)},`,
    });
    expect(keys.previous?.map((p) => p.id)).toEqual([keyId(a), keyId(b)]);
  });
  it("falha se a chave está ausente ou vazia", () => {
    expect(() => loadMasterKeys({})).toThrow(/BOTBOT_MASTER_KEY/);
    expect(() => loadMasterKeys({ BOTBOT_MASTER_KEY: "  " })).toThrow(/BOTBOT_MASTER_KEY/);
  });
  it("falha se não tem 32 bytes, sem vazar o valor", () => {
    const short = b64(randomBytes(16));
    try {
      loadMasterKeys({ BOTBOT_MASTER_KEY: short });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/32 bytes/);
      expect((e as Error).message).not.toContain(short);
    }
  });
  it("falha com chave anterior inválida, sem vazar o valor", () => {
    const bad = b64(randomBytes(8));
    try {
      loadMasterKeys({ BOTBOT_MASTER_KEY: b64(mk()), BOTBOT_MASTER_KEY_PREVIOUS: bad });
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/BOTBOT_MASTER_KEY_PREVIOUS/);
      expect((e as Error).message).not.toContain(bad);
    }
  });
  it("funciona de ponta a ponta com rotação", () => {
    const oldK = mk();
    const blob = encryptSecret("sk-1", loadMasterKeys({ BOTBOT_MASTER_KEY: b64(oldK) }));
    const rotated = loadMasterKeys({
      BOTBOT_MASTER_KEY: b64(mk()),
      BOTBOT_MASTER_KEY_PREVIOUS: b64(oldK),
    });
    expect(decryptSecret(blob, rotated)).toBe("sk-1");
  });
});
