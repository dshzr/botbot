import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

/** Armazenamento dos arquivos originais das fontes. O driver S3/MinIO entra no Plano 7. */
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

const KEY_PATTERN = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

function assertKey(key: string): void {
  if (!KEY_PATTERN.test(key) || key.includes("..")) throw new InvalidFileKeyError();
}

/** Driver de disco: um arquivo por chave dentro de `dir` (o tipo de mídia fica na fonte, no banco). */
export function createDiskStore(dir: string): FileStore {
  const root = resolve(dir);
  const pathOf = (key: string) => {
    assertKey(key);
    const full = resolve(join(root, key));
    if (!full.startsWith(root + sep)) throw new InvalidFileKeyError();
    return full;
  };
  return {
    async put(key, bytes) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      // Grava num temporário e renomeia: quem lê nunca vê arquivo pela metade.
      const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, bytes);
      await rename(tmp, path);
    },
    async get(key) {
      return new Uint8Array(await readFile(pathOf(key)));
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
  };
}

export {
  ALLOWED_MEDIA_TYPES,
  baseMediaType,
  isAllowedMediaType,
  kindOfMedia,
  MAX_MEDIA_BYTES,
  magicMatches,
} from "./media-rules.ts";
