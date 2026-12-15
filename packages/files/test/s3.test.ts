import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createDiskStore,
  createFileStore,
  createS3Store,
  FileNotFoundError,
  FileStoreUnavailableError,
  InvalidFileKeyError,
  missingS3Vars,
} from "../src/index.ts";

const run = promisify(execFile);
/** Imagem do MinIO só para os testes (a oficial saiu do Docker Hub; a da Chainguard é mantida). */
const MINIO_IMAGE = process.env.MINIO_TEST_IMAGE ?? "cgr.dev/chainguard/minio:latest";

const container = `botbot-test-minio-${randomBytes(4).toString("hex")}`;
const accessKeyId = `t${randomBytes(6).toString("hex")}`;
const secretAccessKey = randomBytes(18).toString("base64url");
let endpoint = "";

const opts = (bucket: string) => ({
  endpoint,
  region: "us-east-1",
  bucket,
  accessKeyId,
  secretAccessKey,
  forcePathStyle: true as const,
});
const bucketName = () => `botbot-test-${randomBytes(4).toString("hex")}`;

async function waitLive(url: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${url}/minio/health/live`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("MinIO de teste não subiu em 30 s");
}

beforeAll(async () => {
  await run("docker", [
    "run",
    "-d",
    "--rm",
    "--name",
    container,
    "-p",
    "127.0.0.1::9000",
    "-e",
    `MINIO_ROOT_USER=${accessKeyId}`,
    "-e",
    `MINIO_ROOT_PASSWORD=${secretAccessKey}`,
    MINIO_IMAGE,
    "server",
    "/tmp/data",
  ]);
  const { stdout } = await run("docker", ["port", container, "9000/tcp"]);
  endpoint = `http://${stdout.trim().split("\n")[0]}`;
  await waitLive(endpoint);
}, 120_000);

afterAll(async () => {
  await run("docker", ["rm", "-f", container]).catch(() => {});
}, 30_000);

describe("createS3Store (MinIO real)", () => {
  it("cria o bucket se faltar, grava, lê, sobrescreve e apaga (apagar de novo não falha)", async () => {
    const store = createS3Store(opts(bucketName()));
    await store.put("ws-1/faq-1/arquivo", new Uint8Array([1, 2, 3]), "application/pdf");
    expect([...(await store.get("ws-1/faq-1/arquivo"))]).toEqual([1, 2, 3]);
    await store.put("ws-1/faq-1/arquivo", new Uint8Array([9]), "application/pdf");
    expect([...(await store.get("ws-1/faq-1/arquivo"))]).toEqual([9]);
    await store.delete("ws-1/faq-1/arquivo");
    await store.delete("ws-1/faq-1/arquivo");
    await expect(store.get("ws-1/faq-1/arquivo")).rejects.toBeInstanceOf(FileNotFoundError);
  });

  it("chave inexistente: o mesmo código ENOENT do driver de disco", async () => {
    const dir = await mkdtemp(join(tmpdir(), "botbot-files-"));
    try {
      const disk = await createDiskStore(dir)
        .get("nao/existe")
        .catch((e: NodeJS.ErrnoException) => e);
      const s3 = await createS3Store(opts(bucketName()))
        .get("nao/existe")
        .catch((e: NodeJS.ErrnoException) => e);
      expect((disk as NodeJS.ErrnoException).code).toBe("ENOENT");
      expect((s3 as NodeJS.ErrnoException).code).toBe("ENOENT");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("duas instâncias criando o mesmo bucket ao mesmo tempo não falham", async () => {
    const bucket = bucketName();
    const a = createS3Store(opts(bucket));
    const b = createS3Store(opts(bucket));
    await Promise.all([
      a.put("x/um", new Uint8Array([1]), "text/plain"),
      b.put("x/dois", new Uint8Array([2]), "text/plain"),
    ]);
    expect([...(await a.get("x/dois"))]).toEqual([2]);
  });

  it("bucket privado: leitura anônima é recusada", async () => {
    const bucket = bucketName();
    await createS3Store(opts(bucket)).put("x/privado", new Uint8Array([7]), "text/plain");
    const res = await fetch(`${endpoint}/${bucket}/x/privado`);
    expect(res.status).toBe(403);
  });

  it("recusa chaves inválidas antes de qualquer rede", async () => {
    // Endpoint inexistente: se fosse à rede, o erro seria de indisponibilidade, não de chave.
    const store = createS3Store({ ...opts("qualquer"), endpoint: "http://127.0.0.1:9" });
    for (const key of ["../fora", "a/../../fora", "/abs", "a//b", "A/b", "a.b", "", "a/", "a\\b"]) {
      await expect(store.put(key, new Uint8Array([1]), "text/plain")).rejects.toBeInstanceOf(
        InvalidFileKeyError,
      );
      await expect(store.get(key)).rejects.toBeInstanceOf(InvalidFileKeyError);
      await expect(store.delete(key)).rejects.toBeInstanceOf(InvalidFileKeyError);
    }
  });

  it("credencial errada → FileStoreUnavailableError sem o segredo na mensagem", async () => {
    const store = createS3Store({ ...opts(bucketName()), secretAccessKey: "segredo-errado-123" });
    const err = await store.put("x/y", new Uint8Array([1]), "text/plain").catch((e) => e);
    expect(err).toBeInstanceOf(FileStoreUnavailableError);
    expect(String(err.message)).not.toContain("segredo-errado-123");
    expect(String(err.message)).not.toContain(secretAccessKey);
  });
});

describe("createS3Store sem MinIO", () => {
  it("MinIO desligado (conexão recusada) → FileStoreUnavailableError rápido e claro", async () => {
    const store = createS3Store({ ...opts("qualquer"), endpoint: "http://127.0.0.1:9" });
    const started = Date.now();
    const err = await store.get("x/y").catch((e) => e);
    expect(err).toBeInstanceOf(FileStoreUnavailableError);
    expect(err.message).toMatch(/armazenamento de arquivos/i);
    expect(err.message).not.toContain(secretAccessKey);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("servidor que aceita a conexão e não responde → erro dentro do tempo limite", async () => {
    const sockets: import("node:net").Socket[] = [];
    const server: Server = createServer((s) => sockets.push(s));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as import("node:net").AddressInfo).port;
    try {
      const store = createS3Store({
        ...opts("qualquer"),
        endpoint: `http://127.0.0.1:${port}`,
        timeoutMs: 500,
      });
      const started = Date.now();
      const err = await store.put("x/y", new Uint8Array([1]), "text/plain").catch((e) => e);
      expect(err).toBeInstanceOf(FileStoreUnavailableError);
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    }
  });
});

describe("createFileStore", () => {
  const s3Env = {
    FILES_DRIVER: "s3" as const,
    FILES_DIR: "/tmp/nao-usado",
    S3_ENDPOINT: "http://127.0.0.1:9",
    S3_REGION: "us-east-1",
    S3_BUCKET: "b",
    S3_ACCESS_KEY_ID: "id",
    S3_SECRET_ACCESS_KEY: "valor-secreto-xyz",
  };

  it("padrão disk: grava no FILES_DIR", async () => {
    const dir = await mkdtemp(join(tmpdir(), "botbot-files-"));
    try {
      const store = createFileStore({ FILES_DIR: dir });
      await store.put("a/b", new Uint8Array([4]), "text/plain");
      expect([...(await createDiskStore(dir).get("a/b"))]).toEqual([4]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("FILES_DRIVER=s3 usa o S3 (sem MinIO → indisponível, prova que não é o disco)", async () => {
    const err = await createFileStore(s3Env)
      .get("a/b")
      .catch((e) => e);
    expect(err).toBeInstanceOf(FileStoreUnavailableError);
  });

  it("s3 com variável faltando → erro com o nome, nunca o valor", () => {
    const { S3_BUCKET: _b, ...semBucket } = s3Env;
    expect(missingS3Vars(semBucket)).toEqual(["S3_BUCKET"]);
    let message = "";
    try {
      createFileStore(semBucket);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/S3_BUCKET/);
    expect(message).not.toContain("valor-secreto-xyz");
  });
});
