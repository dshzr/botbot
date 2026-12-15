# Conectores: API do painel

Rotas em `apps/api/src/routes/connectors.ts`. Todas exigem sessão e valem só para o workspace da
sessão (outro workspace ou id que não é UUID → `404 {error:"not_found"}`, como o resto da API).
Mesmas regras de papel das outras rotas de configuração (caixas de entrada, atendentes).

## Formatos

- **ConnectorView** `{id, kind:"http"|"mcp", name, description, allowedHosts, status:"unknown"|"ok"|"error",
  lastError, secretsPreview:{nome:"••••1234"}, config, toolsCount, createdAt, updatedAt}`.
  `config`: MCP `{url, transport}`; HTTP `{}`.
- **ToolView** `{id, connectorId, name, description, inputSchema, enabled, method, urlTemplate,
  headers:[{name, value, secretRef}], bodyTemplate, timeoutMs}` (MCP: `method`, `urlTemplate` e
  `bodyTemplate` `null`, `headers` vazio).
- **Segredos** nunca voltam: só `secretsPreview` (`••••` + 4 últimos; segredo com menos de 8
  caracteres mostra só `••••`). Cabeçalho secreto: o valor vai em `secrets:{nome:valor}` e a
  ferramenta usa `{name, value:null, secretRef:nome}`. No MCP, `authHeader` vira o segredo
  `authorization` (cabeçalho `Authorization` inteiro).

## Rotas

| Rota | Corpo | Resposta |
|---|---|---|
| `GET /api/connectors` | — | `200 {connectors}` |
| `GET /api/connectors/tools` | — | `200 {tools:[{id, connectorId, connectorName, connectorKind, name, description, enabled}]}` (editor do atendente) |
| `POST /api/connectors` | HTTP: `{kind:"http", name, description?, allowedHosts?, secrets?, tools:[{name, description, inputSchema, method, urlTemplate, headers?, bodyTemplate?, timeoutMs?, enabled?}]}`<br>MCP: `{kind:"mcp", name, description?, url, transport:"streamable_http"\|"sse", authHeader?, tools:[{name, enabled?}]}` | `201 {connector, tools}` |
| `GET /api/connectors/:id` | — | `200 {connector, tools}` |
| `PATCH /api/connectors/:id` | parcial; `secrets`/`authHeader`: texto troca, `null` apaga, ausente mantém; `tools` (se vier) é a lista inteira: com `id` mantém o id, sem `id` cria, fora da lista apaga | `200 {connector, tools}` |
| `DELETE /api/connectors/:id` | — | `204` |
| `POST /api/connectors/:id/tools/:toolId/test` | `{args}` | `200 {ok, status, durationMs, body, error:{erro, mensagem}\|null}` |
| `POST /api/connectors/mcp/discover` | `{url, transport, authHeader?}` | `200 {tools:[{name, description, inputSchema}]}` |

Erros: `400 {error:"dados_invalidos", issues:[{path, message}]}` (nome de ferramenta fora de
`[a-z0-9_]{1,48}`, tempo limite fora de 1000–30000 ms, `secretRef` sem segredo, URL inválida, nome
repetido, ferramenta MCP que o servidor não tem). Falha do servidor MCP no `discover`, ao criar ou
ao trocar URL/transporte/autenticação/ferramentas: `422 {error:"falha_mcp", mensagem}` ou
`422 {error:"endereco_nao_permitido", mensagem}` (rede interna), e nada é gravado.

## Regras

- **Domínios permitidos**: sem `allowedHosts` (ou lista vazia), vêm dos hosts das URLs das
  ferramentas (host com variável `{{x}}` fica de fora) ou da URL do servidor MCP.
- **MCP**: ao salvar, o servidor é consultado de novo; descrição e esquema das ferramentas vêm dele,
  não do corpo.
- **Testar** usa o mesmo fetch estrito do turno (SSRF, domínios, tempo limite, 256 KB). Host fora da
  lista → `ok:false`, `erro:"dominio_nao_permitido"`, `mensagem:"domínio não permitido"`. O corpo
  volta como texto, cortado em 4 KB, com segredos trocados por `[segredo]`. O resultado grava
  `status`/`lastError` do conector, menos quando o erro é do argumento de teste
  (`argumentos_invalidos`, status fica como está). Vira `error` só falha de ligação ou
  configuração: tempo esgotado, rede sem resposta, domínio/endereço barrado, conexão ou handshake
  MCP, HTTP 401/403/5xx. Falha do exemplo (HTTP 4xx fora 401/403, ex.: pedido que não existe → 404;
  erro da própria ferramenta MCP) deixa `ok`, sem `lastError`; o erro aparece só no resultado.
  Conector com `status:"error"` fica fora dos turnos até um teste OK ou
  uma alteração.
- **PATCH** que muda ferramentas, segredos, domínios ou servidor volta o status para `unknown`.
- **Atendente**: os ids das ferramentas escolhidas vão em `config.tools.connectorToolIds` no
  `PUT /api/attendants/:id`. Id de outro workspace ou apagado → `400 {error:"ferramenta_invalida"}`.
  Conector apagado não quebra a conversa: ids sem ferramenta são ignorados no turno.
