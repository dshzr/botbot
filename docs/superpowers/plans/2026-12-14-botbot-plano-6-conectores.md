# Botbot — Plano 6: conectores (ferramentas HTTP e servidores MCP)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O dono cadastra ferramentas HTTP (chamar a API de um sistema dele) e servidores MCP remotos,
escolhe quais ferramentas cada atendente pode usar, e o atendente passa a chamá-las nas conversas e na
janela de teste, com proteção contra SSRF, tempo limite e tamanho máximo de resposta.

**Architecture:** `connectors` e `connector_tools` no banco; segredos de cabeçalho cifrados. Um
construtor em `packages/agent` transforma as ferramentas escolhidas na versão do atendente
(`config.tools.connectorToolIds`, já existente) em `BotTool` para o `runTurn` (provedores por chave e
provedores-agente, via MCP do Plano 3). Ferramentas HTTP montam a requisição a partir de um modelo;
MCP remoto usa o cliente oficial de MCP.

**Tech Stack:** o dos Planos 1–5, mais `@modelcontextprotocol/sdk` (cliente: HTTP "streamable" e SSE).

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§6.1 Ferramentas, §6.5, §7 regra 6,
§10 `connectors`/`connector_tools`, §11)

**Pré-requisito:** código dos Planos 1–5 (branch próprio a partir do branch do Plano 5).

## Global Constraints

- Tudo dos Planos 1–5 continua valendo.
- **Quais ferramentas um atendente usa** fica em `config.tools.connectorToolIds` da versão (como os FAQs
  no Plano 2), não numa tabela `attendant_tools` (decisão: a escolha é versionada com o atendente).
  Ids de outro workspace são recusados no `PUT` do atendente (400 `ferramenta_invalida`).
- **SSRF:** toda chamada de conector usa o fetch protegido no **modo estrito** do Plano 2
  (`allowPrivate: false`: bloqueia loopback, rede privada, link-local, metadados), com fixação de DNS,
  sem seguir redirecionamento para endereço bloqueado, e o `Request` completo repassado (método,
  cabeçalhos, corpo) — corrigindo a pendência do Plano 1 de `createGuardedFetch` descartar o
  `Request`.
- **Domínios permitidos:** cada conector tem `allowed_hosts`; a URL final (depois das variáveis) precisa
  ter o host em `allowed_hosts`, senão a chamada nem sai (`dominio_nao_permitido`).
- **Limites:** tempo limite por ferramenta configurável **1–30 s** (padrão **10 s**); resposta lida em
  streaming até **256 KB** (acima → erro `resposta_grande_demais`); o texto devolvido ao modelo é
  cortado em **8.000 caracteres** com aviso "[cortado]".
- **Variáveis da URL e do corpo:** `{{nome}}` vindas dos argumentos do modelo, validados pelo JSON
  Schema dos parâmetros antes de montar; na URL, valores codificados com `encodeURIComponent`; no corpo
  JSON, inseridos como valores JSON (nunca concatenação de texto).
- **Segredos:** valores de cabeçalho marcados como secretos e o cabeçalho de autenticação do MCP são
  cifrados (AES-256-GCM); a API devolve só `••••` + 4 últimos; nunca aparecem em log, em passo do
  turno nem no texto mandado ao modelo.
- **Resultados de ferramenta são dados, não ordens** (regra já do Plano 1) e vão ao modelo dentro do
  delimitador de referência.
- **Idempotência nas novas tentativas do turno:** uma ferramenta que já rodou com sucesso numa tentativa
  que falhou depois **não** roda de novo com os mesmos argumentos na tentativa seguinte do mesmo turno:
  o resultado guardado é reutilizado (resolve a pendência do Plano 1). Ferramentas com método `GET`
  podem repetir.
- **Cancelamento:** ferramenta que estoura o tempo limite tem a requisição abortada de verdade
  (pendência do Plano 1).

## Review Focus

1. **URL com variável que vira `http://169.254.169.254/` ou `http://localhost`** → bloqueada antes de
   sair, passo do turno mostra "endereço não permitido". Teste na Task 2.
2. **API do dono lenta ou que devolve 5 MB** → aborta em 10 s ou em 256 KB, o turno segue com "a
   ferramenta falhou". Teste na Task 2.
3. **Servidor MCP fora do ar ao salvar ou no meio da conversa** → ao salvar, mensagem clara e nada
   gravado; na conversa, falha de ferramenta (e handoff se `onToolFailure`). Testes nas Tasks 3 e 4.
4. **Modelo manda argumentos fora do esquema** → a chamada não sai e o modelo recebe o erro de
   validação resumido. Teste na Task 2.
5. **Retentativa do turno depois de um POST que funcionou** → o POST não é repetido. Teste na Task 4.

---

### Task 1: Tabelas e repositórios de conectores

**Files:**
- Create: `packages/db/src/schema/connectors.ts` (+ migration)
- Modify: `packages/db/src/scoped.ts`
- Test: `packages/db/test/connectors.test.ts`

**Interfaces:**
- Produces:
  - `connectors` (`kind: "http" | "mcp"`, `name`, `description`, `allowed_hosts text[]`,
    `config jsonb` sem segredos, `secrets_encrypted jsonb` (mapa nome → valor cifrado), `status`,
    `last_error`).
  - `connector_tools` (`connector_id`, `name` (único por conector, `[a-z0-9_]{1,48}`), `description`,
    `input_schema jsonb`, `enabled`, e para HTTP `method`, `url_template`, `headers jsonb`
    (`{ name, value | null, secretRef | null }[]`), `body_template` nulo, `timeout_ms`).
  - `scoped(...).connectors.{list, get, insert, update, remove}`,
    `.connectorTools.{listFor(connectorId), getMany(ids), replaceForConnector(connectorId, tools), update}`;
    `getMany` devolve só ids do workspace.

- [ ] **Step 1: Testes** — CRUD; apagar conector apaga ferramentas; `getMany` com id de outro workspace
  ignora; nome de ferramenta inválido → erro; segredos nunca saem em `list`/`get` (só a prévia).
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(db): conectores e ferramentas"`

---

### Task 2: Executor de ferramenta HTTP

**Files:**
- Create: `packages/agent/src/connectors/{http-tool,template,limits}.ts`
- Modify: `packages/agent/src/providers/ssrf.ts` (repassar o `Request` inteiro; modo estrito)
- Test: `packages/agent/test/http-tool.test.ts`

**Interfaces:**
- Produces:
  - `buildHttpTool(def: HttpToolDef, secrets: Record<string, string>, deps: { fetch?: typeof fetch }): BotTool`
    — valida a entrada pelo JSON Schema (convertido para Zod ou validado com um validador de JSON
    Schema; registrar a escolha), monta URL e corpo pelas regras da Global Constraints, confere host
    em `allowedHosts`, chama com o fetch estrito, lê até 256 KB, devolve
    `{ status, body }` (JSON parseado quando `content-type` é JSON, senão texto), cortado em 8.000
    caracteres.
  - `renderUrlTemplate(template, args)`, `renderJsonBody(template, args)`.

- [ ] **Step 1: Testes** (servidor HTTP de teste numa porta liberada só no teste pela injeção do
  `lookup`) — GET com `{{pedido}}` = `12/34 ?x` vira `12%2F34%20%3Fx`; corpo JSON com aspas e quebra
  de linha no argumento continua JSON válido; host fora de `allowedHosts` → erro sem requisição;
  `{{host}}` resolvendo para `127.0.0.1`/`169.254.169.254` → bloqueado; resposta de 5 MB → erro em
  256 KB; servidor que demora 15 s com limite 10 s → abortado (o servidor de teste vê a conexão
  fechada); argumento fora do esquema → erro de validação, sem requisição; cabeçalho secreto chega ao
  servidor mas não aparece no resultado nem na mensagem de erro; redirecionamento para endereço
  privado → bloqueado.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(agent): ferramenta HTTP com proteção contra SSRF e limites"`

---

### Task 3: Cliente de servidor MCP remoto

**Files:**
- Create: `packages/agent/src/connectors/{mcp-client,mcp-tool}.ts`
- Test: `packages/agent/test/mcp-client.test.ts`, `packages/agent/test/fixtures/mcp-test-server.ts`

**Interfaces:**
- Produces:
  - `listMcpTools(def: { url; transport: "streamable_http" | "sse"; authHeader: string | null }, deps): Promise<{ name; description; inputSchema }[]>`
    — conecta pelo fetch estrito, 15 s de limite, encerra a sessão.
  - `buildMcpTool(def, toolName, deps): BotTool` — chama a ferramenta remota, devolve o conteúdo de
    texto (imagens e recursos descritos, não repassados), com os limites da Global Constraints.
  - Sessão MCP aberta por turno e fechada no fim (sem conexões penduradas).

- [ ] **Step 1: Testes** (servidor MCP de teste com o SDK oficial, nas duas formas de transporte) —
  lista as ferramentas; chama uma e recebe o texto; cabeçalho de autenticação errado → erro claro;
  servidor desligado → erro em até 15 s; URL privada → bloqueada; conteúdo acima do limite → cortado.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(agent): ferramentas de servidores MCP remotos"`

---

### Task 4: Ferramentas dos conectores no turno

**Files:**
- Create: `packages/agent/src/connectors/build-tools.ts`
- Modify: `packages/agent/src/turn/run-turn.ts` (resultado reutilizado entre tentativas),
  `apps/api/src/routes/playground.ts`, `apps/worker/src/pipeline/conversation-turn.ts`,
  `apps/api/src/services/attendants.ts`
- Test: `packages/agent/test/build-tools.test.ts`, `packages/agent/test/run-turn-idempotency.test.ts`

**Interfaces:**
- Produces:
  - `buildConnectorTools(deps: { db; workspaceId; masterKeys }, toolIds: string[]): Promise<Record<string, BotTool>>`
    — nome exposto ao modelo `<conector>__<ferramenta>` (normalizado, único); ferramentas
    desabilitadas ou de conector com erro ficam de fora.
  - `runTurn`: cache por turno de `(nome da ferramenta, argumentos em JSON canônico) → resultado`
    para métodos que não são `GET` e para MCP; a tentativa seguinte reutiliza o resultado e registra
    o passo com `reused: true`.
  - Playground e worker passam `buildConnectorTools(...)` junto das ferramentas do FAQ; o `PUT` do
    atendente recusa ids de fora (400 `ferramenta_invalida`).

- [ ] **Step 1: Testes** — atendente com uma ferramenta HTTP: `#ferramenta:loja__pedido {"pedido":"1"}`
  no provedor `fake` chama o servidor de teste e o passo aparece; primeira tentativa chama um POST e
  depois falha por timeout do modelo → na segunda tentativa o POST não é repetido; ferramenta
  desabilitada não é oferecida; id de outro workspace no `PUT` → 400; falha da ferramenta com
  `onToolFailure` → handoff (no worker).
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(agent): ferramentas dos conectores nos turnos"`

---

### Task 5: API e painel de conectores

**Files:**
- Create: `apps/api/src/routes/connectors.ts`, `apps/web/src/app/(app)/conectores/{page.tsx,[id]/page.tsx}`,
  `apps/web/src/components/connectors/{http-tool-form,mcp-form,tool-picker,test-panel}.tsx`
- Modify: `apps/web/src/components/nav-items.ts`, `apps/web/src/components/attendant-editor/tools-section.tsx`
- Test: `apps/api/test/connectors.test.ts`, `e2e/tests/connectors.spec.ts`

**Interfaces:**
- Produces:
  - `GET/POST /api/connectors`, `GET/PATCH/DELETE /api/connectors/:id`;
    `POST /api/connectors/:id/tools/:toolId/test { args }` (roda a ferramenta com valores de exemplo,
    devolve status, tempo e corpo cortado); `POST /api/connectors/mcp/discover { url, transport, authHeader }`
    (lista as ferramentas antes de salvar); ao salvar um MCP, grava as ferramentas escolhidas.
  - Tela **Conectores**: lista e **Nova ferramenta** (escolha: Ferramenta HTTP ou Servidor MCP remoto);
    formulário HTTP com nome, descrição para o modelo, método, URL com variáveis, domínios permitidos
    (preenchido a partir da URL), cabeçalhos com opção "secreto", corpo modelo, parâmetros em JSON
    Schema (com editor simples de campos que gera o esquema), tempo limite e painel **Testar**;
    formulário MCP com URL, transporte, cabeçalho de autenticação, botão **Listar ferramentas** e
    caixas para escolher quais ficam disponíveis. Seção **Ferramentas** do editor do atendente lista
    as ferramentas dos conectores para marcar, além das nativas.

- [ ] **Step 1: Testes** — CRUD e isolamento; segredo nunca volta na resposta; teste de ferramenta com
  host fora da lista → mensagem "domínio não permitido"; descoberta MCP com servidor de teste; E2E:
  criar ferramenta HTTP "pedido" apontando para o servidor de teste do E2E, testar, marcar no
  atendente, e na janela de teste pedir o status do pedido → o passo da ferramenta aparece e a
  resposta usa o resultado.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(web): tela de conectores e ferramentas no atendente"`
