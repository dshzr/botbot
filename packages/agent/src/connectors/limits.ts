/** Limites das ferramentas de conector (Global Constraints do Plano 6). */
export const HTTP_TOOL_TIMEOUT_MIN_MS = 1_000;
export const HTTP_TOOL_TIMEOUT_MAX_MS = 30_000;
export const HTTP_TOOL_TIMEOUT_DEFAULT_MS = 10_000;
/** Bytes lidos da resposta antes de desistir (`resposta_grande_demais`). */
export const HTTP_TOOL_MAX_RESPONSE_BYTES = 256 * 1024;
/** Caracteres do texto devolvido ao modelo. */
export const HTTP_TOOL_MAX_TEXT_CHARS = 8_000;
export const TRUNCATED_MARK = "[cortado]";
/** Saltos de redirecionamento seguidos (cada um conferido de novo). */
export const HTTP_TOOL_MAX_REDIRECTS = 5;

export class ResponseTooLargeError extends Error {
  override name = "ResponseTooLargeError";
  constructor() {
    super("resposta_grande_demais");
  }
}

/**
 * Lê o corpo em streaming até `max` bytes. Passou disso: cancela a leitura (fecha a conexão)
 * e lança `ResponseTooLargeError`, sem acumular o resto.
 */
export async function readLimited(
  body: ReadableStream<Uint8Array> | null,
  max = HTTP_TOOL_MAX_RESPONSE_BYTES,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new ResponseTooLargeError();
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Corta em `max` caracteres e marca com "[cortado]". */
export function truncateText(text: string, max = HTTP_TOOL_MAX_TEXT_CHARS): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n${TRUNCATED_MARK}`;
}
