import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export type MasterKey = { id: string; key: Buffer };
export type MasterKeys = { current: MasterKey; previous?: MasterKey[] };

const VERSION = "v1";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

function keyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 8);
}

function assertKey(k: MasterKey): void {
  if (k.key.length !== KEY_BYTES) {
    throw new Error(`Chave mestra inválida: esperados ${KEY_BYTES} bytes.`);
  }
}

export function encryptSecret(plain: string, keys: MasterKeys): string {
  assertKey(keys.current);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, keys.current.key, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION,
    keys.current.id,
    iv.toString("base64url"),
    tag.toString("base64url"),
    data.toString("base64url"),
  ].join(".");
}

export function decryptSecret(blob: string, keys: MasterKeys): string {
  const parts = blob.split(".");
  if (parts.length !== 5) throw new Error("Segredo criptografado malformado.");
  const [version, id, ivB64, tagB64, dataB64] = parts as [string, string, string, string, string];
  if (version !== VERSION) throw new Error("Versão do segredo criptografado não suportada.");
  const found = [keys.current, ...(keys.previous ?? [])].find((k) => k.id === id);
  if (!found) throw new Error("Chave mestra do segredo não encontrada (id desconhecido).");
  assertKey(found);
  const iv = Buffer.from(ivB64, "base64url");
  const tag = Buffer.from(tagB64, "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Segredo criptografado malformado.");
  }
  try {
    const decipher = createDecipheriv(ALGORITHM, found.key, iv);
    decipher.setAuthTag(tag);
    const data = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return data.toString("utf8");
  } catch {
    throw new Error("Falha ao descriptografar o segredo (dado adulterado ou chave incorreta).");
  }
}

export function last4(plain: string): string {
  return plain.slice(-4);
}

function parseKey(raw: string, name: string): MasterKey {
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== KEY_BYTES) {
    throw new Error(`${name} inválida: deve ser ${KEY_BYTES} bytes em base64.`);
  }
  return { id: keyId(key), key };
}

export function loadMasterKeys(env: NodeJS.ProcessEnv): MasterKeys {
  const raw = env.BOTBOT_MASTER_KEY?.trim();
  if (!raw) throw new Error("BOTBOT_MASTER_KEY ausente: defina 32 bytes em base64.");
  const current = parseKey(raw, "BOTBOT_MASTER_KEY");
  const previous = (env.BOTBOT_MASTER_KEY_PREVIOUS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseKey(s, "BOTBOT_MASTER_KEY_PREVIOUS"));
  return { current, previous };
}
