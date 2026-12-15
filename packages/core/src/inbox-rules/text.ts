/** Minúsculas, sem acento (NFD sem marcas), para comparar textos digitados por pessoas. */
export function fold(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}
