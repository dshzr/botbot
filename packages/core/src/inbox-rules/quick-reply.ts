/**
 * Preenche uma resposta rápida: `{{nome}}` vira o primeiro nome e `{{nome_completo}}` o nome
 * completo. Sem nome, as duas viram vazio e o texto é arrumado (espaços duplos viram um, sem espaço
 * no fim das linhas nem nas pontas), sem mexer nas quebras de linha. Outras variáveis ficam iguais.
 */
export function renderQuickReply(text: string, contact: { name: string | null }): string {
  const full = (contact.name ?? "").trim().replace(/\s+/g, " ");
  const first = full.split(" ")[0] ?? "";
  const out = text.replaceAll("{{nome_completo}}", full).replaceAll("{{nome}}", first);
  if (full !== "" || out === text) return out;
  return out
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+(?=\n)/g, "")
    .replace(/(?<=\n)[ \t]+/g, "")
    .replace(/^[ \t]+|[ \t]+$/g, "");
}
