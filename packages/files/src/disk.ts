import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { assertKey, type FileStore, InvalidFileKeyError } from "./common.ts";

/** Driver de disco: um arquivo por chave dentro de `dir` (o tipo de mídia fica no banco). */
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
