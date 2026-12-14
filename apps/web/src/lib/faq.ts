import { ApiError, errorMessage } from "./api";

export type FaqSummary = {
  id: string;
  name: string;
  entryCount: number;
  sourceCount: number;
  errorCount: number;
  updatedAt: string;
};

export type FaqEntry = {
  id: string;
  question: string;
  variations: string[];
  answer: string;
  updatedAt: string;
};

export type SourceStatus = "na_fila" | "processando" | "pronto" | "erro";

export type FaqSource = {
  id: string;
  kind: "file" | "url";
  title: string;
  url: string | null;
  mediaType: string | null;
  sizeBytes: number | null;
  status: SourceStatus;
  error: string | null;
  chunkCount: number;
  indexedAt: string | null;
};

export const SOURCE_STATUS_LABEL: Record<SourceStatus, string> = {
  na_fila: "Na fila",
  processando: "Processando",
  pronto: "Pronto",
  erro: "Erro",
};

export const isPending = (s: Pick<FaqSource, "status">) =>
  s.status === "na_fila" || s.status === "processando";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md", ".markdown"];

export const hasAcceptedExtension = (name: string) =>
  ACCEPTED_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext));

const FAQ_ERRORS: Record<string, string> = {
  arquivo_grande_demais: "O arquivo passa de 20 MB.",
  tipo_nao_suportado: "Este tipo de arquivo não é suportado. Envie PDF, DOCX, TXT ou Markdown.",
  url_nao_permitida: "Este endereço não pode ser acessado (rede interna ou endereço inválido).",
  fila_indisponivel: "A fila de indexação está indisponível. Tente de novo em instantes.",
};

/** Mensagem em pt-BR para erros das rotas do FAQ (com os códigos próprios delas). */
export function faqErrorMessage(err: unknown): string {
  if (err instanceof ApiError && FAQ_ERRORS[err.code]) return FAQ_ERRORS[err.code] as string;
  return errorMessage(err);
}

export function formatBytes(n: number | null): string {
  if (n === null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
