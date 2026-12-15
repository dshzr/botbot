import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { promisify } from "node:util";
import type { S3StoreOptions } from "@botbot/files";
import { afterAll, beforeAll } from "vitest";

const run = promisify(execFile);
/** Imagem do MinIO só para os testes (a oficial saiu do Docker Hub; a da Chainguard é mantida). */
const MINIO_IMAGE = process.env.MINIO_TEST_IMAGE ?? "cgr.dev/chainguard/minio:latest";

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

/** MinIO avulso (container `botbot-test-minio-*`), removido no fim do arquivo de teste. */
export function useMinio(): { opts: (bucket: string) => S3StoreOptions; bucketName: () => string } {
  const container = `botbot-test-minio-${randomBytes(4).toString("hex")}`;
  const accessKeyId = `t${randomBytes(6).toString("hex")}`;
  const secretAccessKey = randomBytes(18).toString("base64url");
  let endpoint = "";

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

  return {
    opts: (bucket) => ({
      endpoint,
      region: "us-east-1",
      bucket,
      accessKeyId,
      secretAccessKey,
      forcePathStyle: true,
    }),
    bucketName: () => `botbot-test-${randomBytes(4).toString("hex")}`,
  };
}
