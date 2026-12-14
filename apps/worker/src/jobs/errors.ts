import { EmbeddingError, ExtractError } from "@botbot/knowledge";
import type { Logger } from "pino";
import { PageError } from "../fetch-page.ts";
import {
  EMBEDDING_MESSAGES,
  EXTRACT_MESSAGES,
  MISSING_FILE_MESSAGE,
  PAGE_MESSAGES,
  UNKNOWN_MESSAGE,
} from "../messages.ts";

export class MissingFileError extends Error {
  override name = "MissingFileError";
}

/**
 * Traduz um erro de indexação: mensagem pt-BR para o dono e se vale tentar de novo.
 * Só `indisponivel` (serviço de embeddings fora do ar) é transitório; o resto não muda
 * numa nova tentativa, inclusive erros desconhecidos (ex.: RangeError de recursão profunda).
 * No log vão só o código e o status HTTP, nunca corpo de resposta nem chave.
 */
export function classify(err: unknown, log: Logger): { message: string; retriable: boolean } {
  if (err instanceof ExtractError) {
    return { message: EXTRACT_MESSAGES[err.code], retriable: false };
  }
  if (err instanceof PageError) return { message: PAGE_MESSAGES[err.code], retriable: false };
  if (err instanceof MissingFileError) return { message: MISSING_FILE_MESSAGE, retriable: false };
  if (err instanceof EmbeddingError) {
    log.warn(
      { code: err.code, ...(err.statusCode !== undefined ? { status: err.statusCode } : {}) },
      "falha ao gerar embeddings",
    );
    return { message: EMBEDDING_MESSAGES[err.code], retriable: err.code === "indisponivel" };
  }
  log.error(
    { errorType: err instanceof Error ? err.name : typeof err },
    "erro inesperado ao indexar",
  );
  return { message: UNKNOWN_MESSAGE, retriable: false };
}
