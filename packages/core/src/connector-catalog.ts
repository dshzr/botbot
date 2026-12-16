/**
 * Catálogo de conectores prontos (P10-3): arquivo estático e versionado. A aba Conectores e o
 * Copiloto leem daqui; o motor OAuth (P10-1) é o mesmo para qualquer entrada `mcp_oauth`.
 *
 * Só URL oficial confirmada. As entradas abaixo são o ponto de partida; a lista completa vem da
 * pesquisa de serviços (pesquisa-conectores-catalogo.md).
 */

/** `mcp_oauth`: MCP remoto com login; `mcp_key`/`http_key`: o dono cola a chave no campo seguro. */
export type ConnectorCatalogKind = "mcp_oauth" | "mcp_key" | "http_key";

export type ConnectorCatalogEntry = {
  /** `[a-z0-9_-]{1,64}`, estável (vai para o banco em `connectors.catalog_id`). */
  id: string;
  nome: string;
  categoria: string;
  /** pt-BR, uma ou duas frases para o card. */
  descricao: string;
  /** SVG local em `apps/web/public/connectors/`. */
  icone: string;
  tipo: ConnectorCatalogKind;
  /** URL oficial do servidor MCP (tipos `mcp_*`). */
  mcpUrl?: string;
  transport?: "streamable_http" | "sse";
  /**
   * `dcr`: o servidor aceita registro dinâmico (RFC 7591). `fixo`: precisa de um app cadastrado
   * pelo Botbot, lido de `OAUTH_<oauthEnv>_CLIENT_ID`/`_CLIENT_SECRET`; sem eles o card fica
   * "em breve" (`disponivel: false`).
   */
  oauthApp?: "dcr" | "fixo";
  /** Sufixo das variáveis do app fixo, ex.: `GITHUB` → `OAUTH_GITHUB_CLIENT_ID`. */
  oauthEnv?: string;
  escopos?: string[];
  ajuda: string;
  /** Ferramentas do serviço que valem a pena ligar no atendente. */
  ferramentasSugeridas: string[];
  /** Ferramentas que escrevem no serviço: o Copiloto pede confirmação do dono antes (P10-5). */
  ferramentasEscrita?: string[];
  /** Palavras de negócio para `sugerir_conectores` (sem acento, minúsculas). */
  negocios: string[];
  /** Serve para quase qualquer negócio (aparece quando nada mais combina). */
  geral?: boolean;
};

export const CONNECTOR_CATALOG: readonly ConnectorCatalogEntry[] = [
  {
    id: "notion",
    nome: "Notion",
    categoria: "Produtividade",
    descricao:
      "Consulte páginas e bases do Notion: cardápio, tabela de preços, políticas e anotações da equipe.",
    icone: "/connectors/notion.svg",
    tipo: "mcp_oauth",
    mcpUrl: "https://mcp.notion.com/mcp",
    transport: "streamable_http",
    oauthApp: "dcr",
    ajuda: "https://developers.notion.com/docs/mcp",
    ferramentasSugeridas: ["notion-search", "notion-fetch"],
    ferramentasEscrita: ["notion-create-pages", "notion-update-page"],
    negocios: ["cardapio", "documentos", "base de conhecimento", "equipe", "anotacoes"],
    geral: true,
  },
  {
    id: "linear",
    nome: "Linear",
    categoria: "Projetos",
    descricao: "Abra e consulte tarefas e chamados no Linear a partir das conversas.",
    icone: "/connectors/linear.svg",
    tipo: "mcp_oauth",
    mcpUrl: "https://mcp.linear.app/mcp",
    transport: "streamable_http",
    oauthApp: "dcr",
    ajuda: "https://linear.app/docs/mcp",
    ferramentasSugeridas: ["list_issues", "get_issue"],
    ferramentasEscrita: ["create_issue", "update_issue"],
    negocios: ["software", "suporte", "chamados", "tecnologia", "agencia", "startup"],
  },
  {
    id: "github",
    nome: "GitHub",
    categoria: "Desenvolvimento",
    descricao: "Consulte issues e repositórios do GitHub para responder clientes sobre o produto.",
    icone: "/connectors/github.svg",
    tipo: "mcp_oauth",
    mcpUrl: "https://api.githubcopilot.com/mcp/",
    transport: "streamable_http",
    oauthApp: "fixo",
    oauthEnv: "GITHUB",
    escopos: ["repo", "read:org"],
    ajuda: "https://github.com/github/github-mcp-server",
    ferramentasSugeridas: ["search_issues", "get_issue"],
    ferramentasEscrita: ["create_issue", "add_issue_comment"],
    negocios: ["software", "desenvolvimento", "codigo aberto", "tecnologia", "startup"],
  },
];

/** Sem acento, minúsculas, só letras/números/espaço. */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Negócios parecidos (o dono escreve "pizzaria", o catálogo diz "restaurante"). */
const FAMILIES: readonly (readonly string[])[] = [
  ["pizzaria", "restaurante", "lanchonete", "hamburgueria", "delivery", "bar", "cafeteria", "padaria", "comida", "cardapio"],
  ["loja", "ecommerce", "varejo", "vendas", "pedidos", "estoque"],
  ["clinica", "consultorio", "salao", "barbearia", "estetica", "agendamento", "agenda"],
  ["software", "tecnologia", "startup", "agencia", "desenvolvimento", "suporte"],
];

function expand(words: string[]): Set<string> {
  const out = new Set(words);
  for (const fam of FAMILIES) if (fam.some((w) => out.has(w))) for (const w of fam) out.add(w);
  return out;
}

/**
 * Entradas que combinam com o negócio, das mais para as menos relevantes. Nada combina: as
 * entradas `geral`. Nunca vazio enquanto houver alguma `geral`.
 */
export function suggestConnectors(
  negocio: string,
  catalog: readonly ConnectorCatalogEntry[] = CONNECTOR_CATALOG,
  max = 6,
): ConnectorCatalogEntry[] {
  const words = expand(normalizeText(negocio).split(" ").filter((w) => w.length > 2));
  const scored = catalog
    .map((e, i) => {
      const hay = expand(
        normalizeText([...e.negocios, e.categoria, e.descricao].join(" ")).split(" "),
      );
      let score = 0;
      for (const w of words) if (hay.has(w)) score++;
      return { e, i, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.e);
  const general = catalog.filter((e) => e.geral && !scored.includes(e));
  return [...scored, ...general].slice(0, max);
}

/** Variáveis do app fixo de uma entrada (`null` quando não precisa). */
export function catalogAppEnv(entry: ConnectorCatalogEntry): { id: string; secret: string } | null {
  if (entry.tipo !== "mcp_oauth" || entry.oauthApp !== "fixo" || !entry.oauthEnv) return null;
  return {
    id: `OAUTH_${entry.oauthEnv}_CLIENT_ID`,
    secret: `OAUTH_${entry.oauthEnv}_CLIENT_SECRET`,
  };
}
