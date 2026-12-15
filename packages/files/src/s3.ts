import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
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
}

const CONNECT_TIMEOUT_MS = 5_000;
const REQUEST_TIMEOUT_MS = 30_000;

type SdkError = Error & { $metadata?: { httpStatusCode?: number }; Code?: string };

function statusOf(err: unknown): number | undefined {
  return (err as SdkError)?.$metadata?.httpStatusCode;
}

/**
 * Converte erro do SDK em erro do Botbot. A mensagem nunca leva credencial nem resposta crua
 * do servidor: só o tipo do problema.
 */
function unavailable(err: unknown): FileStoreUnavailableError {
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

/**
 * Driver S3 (MinIO em produção). O bucket é criado privado na primeira operação, se faltar.
 * Nenhuma política pública é aplicada: a API serve os arquivos, nunca o S3 direto.
 */
export function createS3Store(opts: S3StoreOptions): FileStore {
  const timeout = opts.timeoutMs;
  const client = new S3Client({
    endpoint: opts.endpoint,
    region: opts.region,
    forcePathStyle: opts.forcePathStyle,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    // Uma tentativa a mais cobre um soluço de rede sem dobrar demais a espera do usuário.
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: timeout ?? CONNECT_TIMEOUT_MS,
      requestTimeout: timeout ?? REQUEST_TIMEOUT_MS,
      throwOnRequestTimeout: true,
    },
  });
  const Bucket = opts.bucket;

  let ready: Promise<void> | null = null;
  const ensureBucket = (): Promise<void> => {
    ready ??= (async () => {
      try {
        await client.send(new HeadBucketCommand({ Bucket }));
        return;
      } catch (err) {
        if (statusOf(err) !== 404) throw unavailable(err);
      }
      try {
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

  return {
    async put(key, bytes, mediaType) {
      assertKey(key);
      await ensureBucket();
      try {
        await client.send(
          new PutObjectCommand({ Bucket, Key: key, Body: bytes, ContentType: mediaType }),
        );
      } catch (err) {
        throw unavailable(err);
      }
    },
    async get(key) {
      assertKey(key);
      await ensureBucket();
      try {
        const res = await client.send(new GetObjectCommand({ Bucket, Key: key }));
        if (!res.Body) throw new FileNotFoundError();
        return await res.Body.transformToByteArray();
      } catch (err) {
        if (err instanceof FileNotFoundError) throw err;
        if ((err as SdkError).name === "NoSuchKey" || statusOf(err) === 404) {
          throw new FileNotFoundError();
        }
        throw unavailable(err);
      }
    },
    async delete(key) {
      assertKey(key);
      await ensureBucket();
      try {
        // Apagar o que não existe não é erro no S3 (igual ao `rm -f` do disco).
        await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
      } catch (err) {
        throw unavailable(err);
      }
    },
  };
}
