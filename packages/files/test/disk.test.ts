import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDiskStore, type FileStore, InvalidFileKeyError } from "../src/index.ts";

let dir: string;
let store: FileStore;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "botbot-files-"));
  store = createDiskStore(dir);
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe("createDiskStore", () => {
  it("grava, lê, sobrescreve e apaga (apagar de novo não falha)", async () => {
    await store.put("ws-1/faq-1/arquivo", new Uint8Array([1, 2, 3]), "application/pdf");
    expect([...(await store.get("ws-1/faq-1/arquivo"))]).toEqual([1, 2, 3]);
    await store.put("ws-1/faq-1/arquivo", new Uint8Array([9]), "application/pdf");
    expect([...(await store.get("ws-1/faq-1/arquivo"))]).toEqual([9]);
    await store.delete("ws-1/faq-1/arquivo");
    await expect(store.get("ws-1/faq-1/arquivo")).rejects.toThrow();
    await store.delete("ws-1/faq-1/arquivo");
    expect((await readdir(join(dir, "ws-1", "faq-1"))).filter((f) => f.endsWith(".tmp"))).toEqual(
      [],
    );
  });

  it("recusa chaves com ../, barra inicial, maiúsculas, pontos e vazias", async () => {
    for (const key of ["../fora", "a/../../fora", "/abs", "a//b", "A/b", "a.b", "", "a/", "a\\b"]) {
      await expect(store.put(key, new Uint8Array([1]), "text/plain")).rejects.toBeInstanceOf(
        InvalidFileKeyError,
      );
      await expect(store.get(key)).rejects.toBeInstanceOf(InvalidFileKeyError);
      await expect(store.delete(key)).rejects.toBeInstanceOf(InvalidFileKeyError);
    }
  });
});
