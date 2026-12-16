import { createWriteStream } from "node:fs";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  assertKey,
  FileNotFoundError,
  type FileStore,
  FileStoreUnavailableError,
} from "./common.ts";

export interface S3StoreOptions {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** MinIO só funciona com o bucket no caminho (`/<bucket>/<chave>`). */
  forcePathStyle: true;
  /**
   * Tempo máximo para conectar e para cada requisição responder (padrão 5 s para conectar,
   * 30 s por requisição, o bastante para 10 MB na rede interna).
   */
  timeoutMs?: number;
  /** Tempo máximo por requisição quando não há `timeoutMs` (backups grandes pedem mais). */
  requestTimeoutMs?: number;
}

const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;

type SdkError = Error & { $metadata?: { httpStatusCode?: number }; Code?: string };

function statusOf(err: unknown): number | undefined {
  return (err as SdkError)?.$metadata?.httpStatusCode;
}

function isNotFound(err: unknown): boolean {
  const name = (err as SdkError)?.name;
  return name === "NoSuchKey" || name === "NotFound" || statusOf(err) === 404;
}

/**
 * Converte erro do SDK em erro do Botbot. A mensagem nunca leva credencial nem resposta crua
 * do servidor: só o tipo do problema.
 */
function unavailable(err: unknown): FileStoreUnavailableError {
  if (err instanceof FileStoreUnavailableError) return err;
  const status = statusOf(err);
  if (status === 401 || status === 403) {
    return new FileStoreUnavailableError(
      "O armazenamento de arquivos recusou o acesso (confira S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY).",
    );
  }
  return new FileStoreUnavailableError(
    "O armazenamento de arquivos (S3/MinIO) está fora do ar ou não respondeu a tempo.",
  );
}

/** Chave de objeto bruto (backups): permite ponto, nunca `..`, barra inicial ou `//`. */
const OBJECT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;
function assertObjectKey(key: string): void {
  if (!OBJECT_KEY.test(key) || key.includes("..")) throw new Error("chave de objeto inválida");
}

export interface S3ObjectInfo {
  key: string;
  size: number;
  etag: string;
}

/**
 * Acesso direto a um bucket (backups e espelho). O bucket é criado privado na primeira
 * operação, se faltar. Erros de rede/acesso viram `FileStoreUnavailableError`.
 */
export interface S3Bucket {
  readonly name: string;
  putObject(
    key: string,
    body: Uint8Array | Readable,
    opts?: { contentType?: string; contentLength?: number },
  ): Promise<void>;
  /** Baixa para um arquivo local. Chave inexistente → `FileNotFoundError`. */
  downloadToFile(key: string, path: string): Promise<void>;
  getBytes(key: string): Promise<Uint8Array>;
  listObjects(prefix: string): Promise<S3ObjectInfo[]>;
  deleteObject(key: string): Promise<void>;
  /** Cópia feita pelo próprio servidor S3, de outro bucket da mesma conta. */
  copyFrom(sourceBucket: string, sourceKey: string, destKey: string): Promise<void>;
}

export function createS3Bucket(opts: S3StoreOptions): S3Bucket {
  const client = new S3Client({
    endpoint: opts.endpoint,
    region: opts.region,
    forcePathStyle: opts.forcePathStyle,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    // Uma tentativa a mais cobre um soluço de rede sem dobrar demais a espera do usuário.
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: opts.timeoutMs ?? CONNECT_TIMEOUT_MS,
      requestTimeout: opts.timeoutMs ?? opts.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
  const Bucket = opts.bucket;

  let ready: Promise<void> | null = null;
  const ensure = (): Promise<void> => {
    ready ??= (async () => {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
        return;
      } catch (err) {
        if (statusOf(err) !== 404) throw unavailable(err);
      }
      try {
        // Sem política pública: o bucket nasce privado.
        await client.send(new CreateBucketCommand({ Bucket }));
      } catch (err) {
        // Outra instância criou ao mesmo tempo: tudo certo.
        const name = (err as SdkError).name;
        if (name !== "BucketAlreadyOwnedByYou" && name !== "BucketAlreadyExists") {
          throw unavailable(err);
        }
      }
    })().catch((err) => {
      ready = null; // tenta de novo na próxima operação
      throw err;
    });
    return ready;
  };

  const send = async <T>(fn: () => Promise<T>): Promise<T> => {
    await ensure();
    try {
      return await fn();
    } catch (err) {
      if (isNotFound(err)) throw new FileNotFoundError();
      throw unavailable(err);
    }
  };

  return {
    name: Bucket,
    async putObject(key, body, o = {}) {
      assertObjectKey(key);
      await send(() =>
        client.send(
          new PutObjectCommand({
            Bucket,
            Key: key,
            Body: body,
            ...(o.contentType ? { ContentType: o.contentType } : {}),
            ...(o.contentLength !== undefined ? { ContentLength: o.contentLength } : {}),
          }),
        ),
      );
    },
    async downloadToFile(key, path) {
      assertObjectKey(key);
      await send(async () => {
        const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        if (!res.Body) throw new FileNotFoundError();
        await pipeline(res.Body as Readable, createWriteStream(path, { mode: 0o600 }));
      });
    },
    async getBytes(key) {
      assertObjectKey(key);
      return send(async () => {
        const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        if (!res.Body) throw new FileNotFoundError();
        return res.Body.transformToByteArray();
      });
    },
    async listObjects(prefix) {
      const out: S3ObjectInfo[] = [];
      let token: string | undefined;
      do {
        const res = await send(() =>
          client.send(
            new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }),
          ),
        );
        for (const o of res.Contents ?? []) {
          if (o.Key) out.push({ key: o.Key, size: o.Size ?? 0, etag: o.ETag ?? "" });
        }
        token = res.IsTruncated ? res.NextContinuationToken : undefined;
      } while (token);
      return out;
    },
    async deleteObject(key) {
      assertObjectKey(key);
      // Apagar o que não existe não é erro no S3.
      await send(() => client.send(new DeleteObjectCommand({ Bucket, Key: key })));
    },
    async copyFrom(sourceBucket, sourceKey, destKey) {
      assertObjectKey(sourceKey);
      assertObjectKey(destKey);
      await send(() =>
        client.send(
          new CopyObjectCommand({
            Bucket,
            Key: destKey,
            CopySource: `${sourceBucket}/${sourceKey.split("/").map(encodeURIComponent).join("/")}`,
          }),
        ),
      );
    },
  };
}

/**
 * Driver S3 (MinIO em produção) do `FileStore`. O bucket é criado privado na primeira operação,
 * se faltar. Nenhuma política pública é aplicada: a API serve os arquivos, nunca o S3 direto.
 */
export function createS3Store(opts: S3StoreOptions): FileStore {
  const bucket = createS3Bucket(opts);
  return {
    async put(key, bytes, mediaType) {
      assertKey(key);
      await bucket.putObject(key, bytes, { contentType: mediaType });
    },
    async get(key) {
      assertKey(key);
      return bucket.getBytes(key);
    },
    async delete(key) {
      assertKey(key);
      await bucket.deleteObject(key);
    },
  };
}
