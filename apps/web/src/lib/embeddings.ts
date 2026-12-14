import { ApiError, errorMessage } from "./api";

export type EmbeddingStatus = { total: number; pronto: number; erro: number; pendente: number };

/** `GET /api/workspace/embedding`; `target` é `ollama-local` ou o ID de um provedor. */
export type EmbeddingSettings = { target: string; model: string; status: EmbeddingStatus };

export const OLLAMA_TARGET = "ollama-local";
export const DEFAULT_EMBEDDING_MODEL = "bge-m3";

const EMBEDDING_ERRORS: Record<string, string> = {
  indisponivel:
    "Não consegui falar com o serviço de embeddings. Confira se o Ollama está no ar com o modelo baixado, ou a chave e o modelo do provedor.",
  dimensao_errada:
    "Este modelo não devolve vetores de 1024 números. Escolha outro (por exemplo bge-m3 ou text-embedding-3-small).",
  sem_suporte: "Este tipo de provedor não faz embeddings. Escolha outro provedor.",
  fila_indisponivel: "A fila de indexação está indisponível. Tente de novo em instantes.",
  provider_not_found: "Provedor não encontrado.",
};

/** Mensagem em pt-BR para erros do `PUT /api/workspace/embedding`. */
export function embeddingErrorMessage(err: unknown): string {
  if (err instanceof ApiError && EMBEDDING_ERRORS[err.code])
    return EMBEDDING_ERRORS[err.code] as string;
  return errorMessage(err);
}
