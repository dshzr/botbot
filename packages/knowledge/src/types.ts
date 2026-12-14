export type Section = { title: string | null; page: number | null; text: string };

export type Chunk = {
  ord: number;
  title: string | null;
  page: number | null;
  text: string;
  tokens: number;
};

export type ExtractErrorCode = "sem_texto" | "tipo_nao_suportado" | "arquivo_corrompido";

export class ExtractError extends Error {
  readonly code: ExtractErrorCode;
  constructor(code: ExtractErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ExtractError";
    this.code = code;
  }
}

/** Mesma regra do Plano 1 (`@botbot/agent`): ceil(caracteres / 4). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
