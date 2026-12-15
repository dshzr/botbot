/** Armazenamento de arquivos (fontes do FAQ, mídias). Drivers: disco (dev) e S3/MinIO. */
export interface FileStore {
  put(key: string, bytes: Uint8Array, mediaType: string): Promise<void>;
  get(key: string): Promise<Uint8Array>;
  delete(key: string): Promise<void>;
}

export class InvalidFileKeyError extends Error {
  override name = "InvalidFileKeyError";
  constructor() {
    super("chave de arquivo inválida");
  }
}

/**
 * Arquivo não existe. Leva `code = "ENOENT"`, o mesmo do erro do driver de disco, para quem já
 * trata `ENOENT` continuar funcionando com qualquer driver.
 */
export class FileNotFoundError extends Error {
  override name = "FileNotFoundError";
  readonly code = "ENOENT";
  constructor() {
    super("arquivo não encontrado");
  }
}

/** Armazenamento fora do ar, sem resposta ou recusando o acesso. A API responde 503. */
export class FileStoreUnavailableError extends Error {
  override name = "FileStoreUnavailableError";
}

const KEY_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

export function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key) || key.includes("..")) throw new InvalidFileKeyError();
}
