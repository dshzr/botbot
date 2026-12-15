/**
 * Monta elementos só com `textContent` e atributos: nenhum texto vindo do servidor ou do visitante
 * passa por `innerHTML` (o pacote é conferido no teste).
 */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (name === "class") node.className = value;
    else node.setAttribute(name, value);
  }
  for (const child of children) {
    node.append(typeof child === "string" ? document.createTextNode(child) : child);
  }
  return node;
}

/** Cor da caixa só se for hexadecimal (`#abc`, `#aabbcc`, `#aabbccdd`); senão o padrão. */
export function safeColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)
    ? value
    : fallback;
}
