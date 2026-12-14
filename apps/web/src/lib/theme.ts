export type Tema = "sistema" | "claro" | "escuro";

/** Põe/remove `data-tema` no `<html>` e grava o cookie `tema` (1 ano). */
export function aplicarTema(valor: Tema): void {
  const html = document.documentElement;
  if (valor === "sistema") delete html.dataset.tema;
  else html.dataset.tema = valor;
  // biome-ignore lint/suspicious/noDocumentCookie: cookie simples lido pelo layout no servidor.
  document.cookie = `tema=${valor}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
}
