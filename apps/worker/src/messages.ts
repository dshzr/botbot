import type { EmbeddingErrorCode, ExtractErrorCode } from "@botbot/knowledge";
import type { PageErrorCode } from "./fetch-page.ts";

/** Motivos mostrados ao dono (pt-BR), por código de erro. */
export const EXTRACT_MESSAGES: Record<ExtractErrorCode, string> = {
  sem_texto: "Não achei texto neste arquivo (parece uma imagem escaneada)",
  tipo_nao_suportado: "Este tipo de arquivo não é suportado. Envie PDF, DOCX, TXT ou Markdown.",
  arquivo_corrompido: "Não consegui ler este arquivo. Ele pode estar corrompido ou protegido.",
};

export const EMBEDDING_MESSAGES: Record<EmbeddingErrorCode, string> = {
  dimensao_errada: "O modelo de embeddings não devolve 1024 números por vetor.",
  indisponivel: "O serviço de embeddings não respondeu. Confira o endereço, a chave e o modelo.",
  sem_suporte: "Este tipo de provedor não oferece embeddings.",
};

export const PAGE_MESSAGES: Record<PageErrorCode, string> = {
  url_nao_permitida: "Este endereço não pode ser acessado (rede interna ou endereço inválido).",
  pagina_grande_demais: "A página é grande demais (o limite é 5 MB).",
  tipo_nao_suportado: "A página não é HTML nem texto simples.",
  pagina_indisponivel: "Não consegui abrir a página. Confira o endereço e tente de novo.",
};

export const URL_NO_TEXT_MESSAGE =
  "Não achei texto nesta página (ela pode depender de JavaScript).";

export const MISSING_FILE_MESSAGE = "O arquivo original não foi encontrado. Envie-o de novo.";
export const UNKNOWN_MESSAGE =
  "Não consegui processar esta fonte por um erro inesperado. Tente de novo.";
