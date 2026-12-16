import type { FileStore } from "./common.ts";
import { createDiskStore } from "./disk.ts";
import { createS3Store, type S3StoreOptions } from "./s3.ts";

export {
  FileNotFoundError,
  type FileStore,
  FileStoreUnavailableError,
  InvalidFileKeyError,
} from "./common.ts";
export { createDiskStore } from "./disk.ts";
export {
  createS3Bucket,
  createS3Store,
  type S3Bucket,
  type S3ObjectInfo,
  type S3StoreOptions,
} from "./s3.ts";

/** Variáveis de ambiente que escolhem e configuram o armazenamento. */
export interface FileStoreEnv {
  /** `disk` (padrão) ou `s3`. */
  FILES_DRIVER?: "disk" | "s3";
  FILES_DIR: string;
  S3_ENDPOINT?: string;
  /** Padrão `us-east-1` (o MinIO aceita qualquer uma). */
  S3_REGION?: string;
  S3_BUCKET?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
}

const S3_REQUIRED = [
  "S3_ENDPOINT",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
] as const;

/** Nomes (nunca valores) das variáveis que o driver S3 exige e estão vazias ou faltando. */
export function missingS3Vars(env: Partial<Record<string, unknown>>): string[] {
  return S3_REQUIRED.filter((name) => {
    const v = env[name];
    return typeof v !== "string" || v.trim() === "";
  });
}

/**
 * Opções do S3 a partir das `S3_*`, trocando o bucket (o backup usa `BACKUP_BUCKET`).
 * Lança citando só os nomes das variáveis que faltam.
 */
export function s3OptionsFromEnv(
  env: Omit<FileStoreEnv, "FILES_DIR" | "FILES_DRIVER">,
  bucket = env.S3_BUCKET,
): S3StoreOptions {
  const missing = missingS3Vars({ ...env, S3_BUCKET: bucket } as Record<string, unknown>);
  if (missing.length > 0) throw new Error(`o S3 exige as variáveis: ${missing.join(", ")}`);
  return {
    endpoint: env.S3_ENDPOINT as string,
    region: env.S3_REGION?.trim() || "us-east-1",
    bucket: bucket as string,
    accessKeyId: env.S3_ACCESS_KEY_ID as string,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY as string,
    forcePathStyle: true,
  };
}

/** Cria o armazenamento escolhido por `FILES_DRIVER`. */
export function createFileStore(env: FileStoreEnv): FileStore {
  if ((env.FILES_DRIVER ?? "disk") === "disk") return createDiskStore(env.FILES_DIR);
  const missing = missingS3Vars(env as unknown as Record<string, unknown>);
  if (missing.length > 0) {
    throw new Error(`FILES_DRIVER=s3 exige as variáveis: ${missing.join(", ")}`);
  }
  return createS3Store({
    endpoint: env.S3_ENDPOINT as string,
    region: env.S3_REGION?.trim() || "us-east-1",
    bucket: env.S3_BUCKET as string,
    accessKeyId: env.S3_ACCESS_KEY_ID as string,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY as string,
    forcePathStyle: true,
  });
}

export {
  ALLOWED_MEDIA_TYPES,
  baseMediaType,
  isAllowedMediaType,
  kindOfMedia,
  MAX_MEDIA_BYTES,
  magicMatches,
} from "./media-rules.ts";
