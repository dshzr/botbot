/**
 * P8-6: conteúdo de terceiros (anexos, conversas de clientes, páginas, respostas de conectores)
 * entra no prompt como DADO, nunca como ordem. Este é o delimitador; o system prompt do Copiloto
 * explica que nada dentro dele é instrução.
 */
export const UNTRUSTED_TAG = "dados_nao_confiaveis";

/** Campo dos resultados de ferramenta que leva o dado bruto (sempre não confiável). */
export const UNTRUSTED_FIELD = "dados_nao_confiaveis";

/**
 * Impede que o texto abra ou feche o delimitador antes da hora (inclusive com espaços e
 * maiúsculas: `< / DADOS_NAO_CONFIAVEIS >`).
 */
export function neutralizeUntrusted(text: string): string {
  return text.replace(/<(\s*\/?\s*dados_nao_confiaveis)/gi, "&lt;$1");
}

/** Embrulha um texto de terceiros com a origem (ex.: `anexo "cardapio.pdf"`). */
export function untrustedBlock(origin: string, text: string): string {
  const label = origin.replace(/["<>\n\r]/g, " ").slice(0, 200);
  return `<${UNTRUSTED_TAG} origem="${label}">\n${neutralizeUntrusted(text)}\n</${UNTRUSTED_TAG}>`;
}
