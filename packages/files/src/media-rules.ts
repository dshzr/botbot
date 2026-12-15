/** Tamanho máximo de um anexo (R-AC): o mesmo no painel e no WhatsApp. */
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

/** Tipos aceitos (R-AC). Imagem e PDF têm a assinatura dos primeiros bytes conferida. */
export const ALLOWED_MEDIA_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/ogg",
  "audio/mpeg",
  "audio/mp4",
  "audio/webm",
  "audio/wav",
]);

/** `audio/ogg; codecs=opus` → `audio/ogg` (o WhatsApp manda parâmetros no tipo). */
export function baseMediaType(mediaType: string | null | undefined): string {
  return (mediaType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isAllowedMediaType(mediaType: string | null | undefined): boolean {
  return ALLOWED_MEDIA_TYPES.has(baseMediaType(mediaType));
}

const startsWith = (bytes: Uint8Array, sig: number[], offset = 0) =>
  bytes.length >= offset + sig.length && sig.every((b, i) => bytes[offset + i] === b);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** Os bytes batem com o tipo declarado? Áudio não tem checagem (formatos com cabeçalho variável). */
export function magicMatches(mediaType: string, bytes: Uint8Array): boolean {
  switch (baseMediaType(mediaType)) {
    case "image/png":
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return startsWith(bytes, ascii("GIF87a")) || startsWith(bytes, ascii("GIF89a"));
    case "image/webp":
      return startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8);
    case "application/pdf":
      return startsWith(bytes, ascii("%PDF-"));
    default:
      return true;
  }
}

/** Tipo da mensagem pelo tipo do arquivo. */
export function kindOfMedia(mediaType: string): "image" | "audio" | "document" {
  const base = baseMediaType(mediaType);
  if (base.startsWith("image/")) return "image";
  if (base.startsWith("audio/")) return "audio";
  return "document";
}
