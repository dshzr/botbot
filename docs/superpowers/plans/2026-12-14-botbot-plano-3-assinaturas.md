# Botbot — Plano 3: assinaturas do Claude e do ChatGPT como provedores

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O dono clica em "Conectar conta do Claude" ou "Conectar conta do ChatGPT", entra com a
própria conta na página oficial, e passa a escolher os modelos da assinatura no atendente e na
janela de teste, sem chave de API.

**Architecture:** Um segundo tipo de provedor, o **provedor-agente**, roda o turno inteiro dentro de
um processo oficial: o Claude Code pelo **Claude Agent SDK** e o Codex pelo **`codex app-server`**
(JSON-RPC por stdio). O `runTurn` do Plano 1 ganha um caminho para esse tipo; as ferramentas do
Botbot entram como servidor MCP. O login roda o próprio CLI, numa pasta de credenciais só do Botbot,
por workspace; o Botbot nunca lê nem guarda a credencial.

**Tech Stack:** o dos Planos 1 e 2, mais `@anthropic-ai/claude-agent-sdk` (versão fixa), `@openai/codex`
(versão fixa, binário `codex`), SDK de MCP (`@modelcontextprotocol/sdk`) para o servidor local do Codex.

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§8 "Assinatura do Claude",
"Assinatura do ChatGPT", §3 risco, §11)

**Pré-requisito:** código dos Planos 1 e 2 (branch próprio criado a partir do branch do Plano 2).

## Global Constraints

- Tudo dos Planos 1 e 2 continua valendo (Node `>=22.19`, `scoped`, segredos, pt-BR, estilo Apple,
  APIs conferidas na versão instalada).
- **Credenciais isoladas por workspace:** `CLAUDE_CONFIG_DIR=<BOTBOT_DATA_DIR>/subscriptions/<workspaceId>/claude`
  e `CODEX_HOME=<BOTBOT_DATA_DIR>/subscriptions/<workspaceId>/codex` (pastas com permissão `0700`).
  `BOTBOT_DATA_DIR` padrão `./.data` (já ignorado pelo git). O Botbot nunca abre, lê, copia nem
  registra os arquivos dessas pastas; só roda os comandos oficiais (`auth login`, `auth status`,
  `logout`) e apaga a pasta ao desconectar.
- **Ambiente dos processos:** só o necessário (`PATH`, `HOME` apontando para uma pasta vazia por
  turno, a pasta de credenciais, `DISABLE_AUTOUPDATER=1`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`);
  `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY` e qualquer outra variável do servidor
  **nunca** passam para esses processos.
- **Cada turno:** pasta de trabalho vazia e descartável (apagada no fim, mesmo com erro); nenhuma
  ferramenta nativa (terminal, arquivos, web, subagentes, edição); nenhuma configuração do usuário
  (`settingSources: []` no Claude; config isolada no Codex); toda permissão ou aprovação pedida é
  **negada**; só as ferramentas do Botbot, via MCP. Limite de passos igual ao do Plano 1
  (`MAX_TOOL_STEPS = 6`), tempo limite e cancelamento iguais.
- **Binários fixos:** o `claude` é o que vem com a versão fixada do Agent SDK (integridade conferida
  pelo lockfile do pnpm, atualizador desligado); o `codex` vem da versão fixada de `@openai/codex`.
  `CLAUDE_BIN`/`CODEX_BIN` só para apontar binários falsos nos testes. A tela mostra a versão
  instalada. **Atualizar pelo painel fica para o Plano 7** (decisão deste plano).
- **Protocolo do app-server gerado do binário:** os tipos TypeScript do JSON-RPC saem do comando de
  geração de esquema do próprio `codex` instalado e ficam commitados em
  `packages/agent/src/providers/codex/protocol/`; nada de adivinhar mensagens.
- Uso contado em tokens; custo aparece como **"assinatura"** (`cost_usd` nulo e `billing:
  "subscription"` no `agent_runs`).
- **Aviso de risco** antes do primeiro login de cada assinatura, com confirmação gravada
  (`risk_acknowledged_at`): "Usar a assinatura num atendente que responde outras pessoas pode ir
  contra os termos do provedor. A conta pode ser limitada ou bloqueada sem aviso." + caixa "Entendo
  o risco".
- Testes nunca dependem de login real: o Claude por uma função de consulta injetável e o Codex por um
  app-server falso em Node que fala o mesmo protocolo gerado.

## Review Focus

1. **Pedido de ferramenta nativa** (o modelo tenta usar terminal, ler arquivo ou buscar na web) → a
   permissão é negada, nada roda, e o turno segue só com as ferramentas do Botbot. Testes nas Tasks
   2 e 3.
2. **Variável de chave no servidor** (`ANTHROPIC_API_KEY` definida na API) → o processo da assinatura
   não a recebe e continua usando a conta conectada. Testes nas Tasks 2 e 3.
3. **Login abandonado no meio** (a pessoa fecha o diálogo) → o processo de login é encerrado em até
   10 minutos ou ao começar outro login; nunca sobram processos. Teste na Task 4.
4. **Conta desconectada ou sessão expirada no meio do uso** → o turno falha com "A conta do Claude
   não está conectada" (ou ChatGPT), usa o modelo de reserva se houver, e o provedor fica com status
   `erro` na tela. Testes nas Tasks 2, 3 e 5.
5. **Pasta temporária do turno** → apagada depois de cada turno, inclusive quando o turno dá erro ou
   é cancelado. Testes nas Tasks 2 e 3.

---

### Task 1: Provedor-agente no núcleo do turno e novos tipos

**Files:**
- Modify: `packages/db/src/schema/ai.ts` (+ migration), `packages/agent/src/providers/types.ts`,
  `packages/agent/src/providers/registry.ts`, `packages/agent/src/turn/run-turn.ts`,
  `packages/agent/src/providers/fake.ts`, `apps/api/src/routes/providers.ts`
- Create: `packages/agent/src/providers/subscription-paths.ts`
- Test: `packages/agent/test/agent-provider.test.ts`, `packages/db/test/providers.test.ts`

**Interfaces:**
- Produces:
  - `PROVIDER_KINDS` ganha `"claude_subscription"` e `"chatgpt_subscription"`; `ai_providers` ganha
    `risk_acknowledged_at` (nulo) e `agent_runs` ganha `billing: "api" | "subscription"` (padrão
    `api`). Provedores de assinatura não têm segredo nem `baseUrl`; no máximo **um de cada tipo por
    workspace** (índice único parcial).
  - `type ModelProvider = AiSdkProvider | AgentProvider` com discriminante `type`:
    `AiSdkProvider = { type: "ai-sdk"; listModels; testConnection; languageModel(modelId) }` (os
    atuais) e
    `AgentProvider = { type: "agent"; listModels(); testConnection(); runAttempt(req: AgentAttemptRequest): Promise<AgentAttemptResult> }`.
  - `type AgentTool = { name: string; description: string; inputSchema: z.ZodTypeAny; execute(input: unknown): Promise<unknown> }`
    (as ferramentas já embrulhadas pelo `runTurn`, que registram passos e aplicam tempo limite).
  - `type AgentAttemptRequest = { modelId: string; instructions: string; transcript: string; images: { data: string; mediaType: string }[]; tools: AgentTool[]; effort: "low" | "medium" | "high" | null; maxOutputTokens: number; maxSteps: number; signal: AbortSignal }`
    — `transcript` é o histórico e o bloco novo em texto, montado por `buildAgentTranscript(messages)`
    (histórico como dado delimitado em `<conversa>`, mensagens novas por último, os mesmos
    neutralizadores de delimitador do `context.ts`).
  - `type AgentAttemptResult = { text: string; hitStepLimit: boolean; usage: { inputTokens: number; outputTokens: number } }`.
  - `class SubscriptionNotConnectedError extends Error` (não transitório: vai direto para a reserva).
  - `subscriptionDirs(dataDir: string, workspaceId: string): { claude: string; codex: string }`
    (cria com `0700`, valida que `workspaceId` é UUID).
  - `createProvider(rec, opts)` recebe também `opts.dataDir` e `rec.workspaceId`; os dois tipos novos
    viram `claudeSubscriptionProvider(...)` e `chatgptSubscriptionProvider(...)` (Tasks 2 e 3; nesta
    task, funções que lançam "não implementado" atrás do tipo).
  - O `fake` ganha o modo agente `fakeAgentProvider()` (só teste) que entende os mesmos comandos de
    texto do `fake` atual (`#ferramenta:nome {json}`, `#erro`, `#lento`) chamando `tools[].execute`.
- `runTurn`: quando `provider.type === "agent"`, a tentativa chama `runAttempt` com as ferramentas
  embrulhadas (mesmos passos, mesmos tempos limite, mesmas ferramentas nativas do Botbot), soma o
  uso, respeita `signal`, e o resto (tentativas, reserva, handoff, limite de passos) é o mesmo código.

- [ ] **Step 1: Testes** — com `fakeAgentProvider`, "#ferramenta:passar_para_humano {"motivo":"x"}"
  gera handoff igual ao caminho do AI SDK; reserva AI SDK é usada quando o agente lança
  `SubscriptionNotConnectedError` (sem novas tentativas no principal); cancelamento aborta o
  `runAttempt`; `buildAgentTranscript` neutraliza `</conversa>` dentro de uma mensagem; segundo
  provedor `claude_subscription` no mesmo workspace → erro de unicidade; a API recusa `secret` e
  `baseUrl` para os tipos de assinatura (400 `campo_nao_permitido`); `subscriptionDirs` com
  `workspaceId` inválido lança.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** · **Step 4: Ver passar** (`pnpm test`,
  `pnpm typecheck`).
- [ ] **Step 5: Commit** · `git commit -m "feat(agent): provedor-agente no turno e tipos de assinatura"`

---

### Task 2: Adaptador da assinatura do Claude (Agent SDK)

**Files:**
- Create: `packages/agent/src/providers/claude-subscription/{index,run-attempt,env,mcp-tools,cli}.ts`
- Test: `packages/agent/test/claude-subscription.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `claudeSubscriptionProvider(deps: { dirs: { claude: string }; query?: QueryFn; cli?: ClaudeCli; tmpRoot?: string }): AgentProvider`
    — `QueryFn` é a assinatura do `query` do Agent SDK (padrão: o real); `ClaudeCli` é
    `{ authStatus(): Promise<{ loggedIn: boolean; account: string | null }>; version(): Promise<string> }`
    rodando o binário com o ambiente da Global Constraints.
  - `runAttempt` chama `query` com: `systemPrompt` = as instruções (substitui o padrão do Claude
    Code), o `transcript` e as imagens como mensagem do usuário, `model`, `cwd` = pasta temporária
    nova, `settingSources: []`, nenhuma ferramenta nativa (opção de ferramentas vazia ou todas as
    nativas em `disallowedTools` — conferir na doc instalada qual o SDK aceita), servidor MCP em
    processo `botbot` criado com as `AgentTool`, permissão negando tudo que não for `mcp__botbot__*`,
    `maxTurns` = `maxSteps`, esforço mapeado se o SDK aceitar, `env` montado por `buildEnv`,
    `abortController` ligado ao `signal`. Lê o texto final e o uso da mensagem de resultado;
    `hitStepLimit` quando o resultado indica limite de turnos.
  - Erro de autenticação do CLI → `SubscriptionNotConnectedError("A conta do Claude não está conectada")`.
  - `listModels()` usa a lista de modelos suportados que o SDK informa; `testConnection()` usa
    `authStatus`.
  - `buildEnv(base: NodeJS.ProcessEnv, dirs): Record<string, string>` — lista de permissão
    explícita (Global Constraints), nunca copia o resto.

- [ ] **Step 1: Testes** (com `query` falso que grava as opções recebidas e devolve mensagens no
  formato do SDK) — as opções têm `settingSources: []`, `cwd` dentro de `tmpRoot`, nenhuma
  ferramenta nativa liberada, só o servidor `botbot`; o `canUseTool` (ou equivalente) nega `Bash`,
  `Read`, `WebFetch` e aceita `mcp__botbot__buscar_faq`; com `ANTHROPIC_API_KEY=x` no ambiente do
  processo de teste, o `env` passado não tem a variável; a pasta temporária não existe mais depois
  de um turno ok, de um turno com erro e de um turno cancelado; resultado de erro de autenticação
  → `SubscriptionNotConnectedError`; uma ferramenta chamada pelo MCP falso executa a `AgentTool` e
  o passo aparece no `TurnResult` (via `runTurn` da Task 1).
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar** conferindo nomes de opções em
  `node_modules/@anthropic-ai/claude-agent-sdk` (tipos `.d.ts` e README da versão instalada). ·
  **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(agent): assinatura do Claude pelo Agent SDK"`

---

### Task 3: Adaptador da assinatura do ChatGPT (`codex app-server`)

**Files:**
- Create: `packages/agent/src/providers/codex/{index,app-server-client,run-attempt,mcp-bridge,cli}.ts`,
  `packages/agent/src/providers/codex/protocol/` (gerado), `packages/agent/scripts/generate-codex-protocol.sh`,
  `packages/agent/test/fixtures/fake-codex-app-server.ts`
- Test: `packages/agent/test/codex-subscription.test.ts`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `chatgptSubscriptionProvider(deps: { dirs: { codex: string }; bin?: string; tmpRoot?: string }): AgentProvider`.
  - `AppServerClient` (JSON-RPC por stdio sobre o processo `codex app-server`, tipado pelo protocolo
    gerado): inicializa, abre conversa/thread com `cwd` temporário, sandbox **somente leitura**,
    política de aprovação **nunca pedir**/negar, instruções do Botbot como instruções base, servidor
    MCP `botbot`; a ferramenta de shell/execução **desligada** pela configuração se o protocolo ou a
    config do Codex permitir, e a política de aprovação que **pede aprovação para todo comando**
    (nunca a que executa sem perguntar), para que qualquer tentativa chegue ao Botbot e seja negada;
    manda o `transcript` (e imagens, se o protocolo aceitar); responde **negar** a qualquer pedido de
    aprovação de comando ou de alteração de arquivo; junta o texto final e o uso;
    encerra o processo no fim, no erro e no cancelamento. Registrar no relatório quais opções do
    protocolo gerado foram usadas para desligar o shell e por quê.
  - `startMcpBridge(tools: AgentTool[]): Promise<{ url: string; token: string; close(): Promise<void> }>`
    — servidor MCP HTTP só em `127.0.0.1`, porta aleatória, exige o token (gerado por turno) em
    cada requisição; vive só durante o turno.
  - Erro de autenticação → `SubscriptionNotConnectedError("A conta do ChatGPT não está conectada")`.
  - `listModels()` pelo método de listar modelos do app-server; `testConnection()` pelo status de
    login do `codex` com `CODEX_HOME` isolado.
  - `scripts/generate-codex-protocol.sh` roda o comando de geração de esquema do `codex` fixado
    (conferir em `codex app-server --help`) e grava em `protocol/`; o arquivo gerado é commitado.

- [ ] **Step 1: Testes** (com o app-server falso, que implementa o mínimo do protocolo gerado e
  registra o que recebeu) — a thread é aberta com sandbox somente leitura e aprovação negada; um
  pedido de aprovação de comando vindo do servidor recebe "negar" e nada é executado; uma chamada de
  ferramenta MCP feita pelo falso ao `url` da ponte com o token certo executa a `AgentTool`, e sem o
  token recebe 401; `OPENAI_API_KEY=x` no ambiente não chega ao processo; o processo e a ponte
  terminam depois do turno ok, com erro e cancelado; resposta de "não autenticado" →
  `SubscriptionNotConnectedError`.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar** (gerar o protocolo primeiro). · **Step 4: Ver
  passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(agent): assinatura do ChatGPT pelo codex app-server"`

---

### Task 4: Login, status e desconexão pela API

**Files:**
- Create: `apps/api/src/services/subscription-login.ts`, `apps/api/src/routes/subscriptions.ts`,
  `apps/api/test/fixtures/{fake-claude-cli,fake-codex-cli}.ts`
- Modify: `apps/api/src/server.ts` (gerenciador de login como dependência), `apps/api/src/env.ts`
  (`BOTBOT_DATA_DIR`, `CLAUDE_BIN`, `CODEX_BIN`), `apps/api/src/routes/providers.ts` (lista mostra
  status e versão das assinaturas), `.env.example`
- Test: `apps/api/test/subscriptions.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces:
  - `POST /api/subscriptions/:kind/risk-ack` (`kind` = `claude` | `chatgpt`) → grava
    `risk_acknowledged_at` (cria o provedor se não existir).
  - `POST /api/subscriptions/:kind/login` → 409 `aviso_de_risco_pendente` sem o aviso confirmado;
    senão inicia o login (Claude: `claude auth login --claudeai`; ChatGPT: login por código de
    dispositivo do `codex` — conferir o nome da opção em `codex login --help`) e devolve
    `{ loginId, url, userCode | null, needsCode: boolean }` assim que o CLI imprimir o link.
  - `POST /api/subscriptions/:kind/login/:loginId/code { code }` → escreve o código no processo
    (Claude, quando o CLI pede código colado); `GET /api/subscriptions/:kind/login/:loginId` →
    `{ state: "aguardando" | "conectado" | "erro" | "expirado", error }`.
  - `DELETE /api/subscriptions/:kind` → roda o logout oficial, apaga a pasta de credenciais e o
    provedor (atendentes que o usavam ficam com "Provedor removido", como no Plano 1).
  - `GET /api/providers` inclui, para assinaturas, `{ status, account, cliVersion }` (status vindo de
    `auth status`, em cache por 60 s).
  - Gerenciador de login: no máximo um login por workspace e tipo; mata o processo ao conectar, ao
    dar erro, ao começar outro, ou depois de **10 minutos**; nenhum texto da saída do CLI além do
    link e do código de dispositivo vai para o cliente ou para o log.

- [ ] **Step 1: Testes** (CLIs falsos em Node via `CLAUDE_BIN`/`CODEX_BIN`, que imprimem um link,
  esperam um código ou um tempo, e gravam um marcador de "logado" na pasta de credenciais) — login
  sem aviso de risco → 409; fluxo completo do Claude com código colado → `conectado` e
  `GET /api/providers` mostra `ok`; fluxo do ChatGPT por código de dispositivo → `conectado`; login
  abandonado → processo morto após o tempo limite (relógio injetável); segundo login mata o
  primeiro; `DELETE` apaga a pasta e o provedor; workspace B não vê nem controla o login do A (404);
  a saída do CLI com um texto parecido com token não aparece no log nem na resposta.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(api): login e status das assinaturas do Claude e do ChatGPT"`

---

### Task 5: Painel — conectar assinaturas e usar os modelos

**Files:**
- Create: `apps/web/src/components/providers/{subscription-card,subscription-login-dialog,risk-dialog}.tsx`
- Modify: `apps/web/src/app/(app)/configuracoes/provedores/providers-view.tsx`,
  `apps/web/src/lib/providers.ts`, seletores de modelo do editor e da janela de teste (mostrar
  "Assinatura" e o custo "assinatura"), `e2e/` (CLIs falsos e `fakeAgentProvider` no ambiente de E2E)
- Test: `e2e/tests/subscriptions.spec.ts`

**Interfaces:**
- Consumes: rotas da Task 4; editor e janela de teste dos Planos 1 e 2.
- Produces: na tela Provedores, dois cartões no topo — "Conta do Claude" e "Conta do ChatGPT" — com
  status (Não conectada, Conectada como <conta>, Erro), versão do CLI, botões **Conectar** /
  **Desconectar**; primeiro clique abre o aviso de risco (texto da Global Constraints) com
  confirmação; depois o diálogo de login mostra o link (abre em nova aba), o código de dispositivo
  quando houver, e o campo "Cole o código aqui" quando o CLI pedir; o status atualiza a cada 2 s
  até conectar. Os seletores de modelo listam os modelos da assinatura conectada com o selo
  "Assinatura"; o painel de passos da janela de teste mostra o custo como "assinatura".

- [ ] **Step 1: Teste E2E** — conectar a conta do Claude (CLI falso): aviso de risco → confirmar →
  colar o código → cartão "Conectada"; escolher um modelo da assinatura num atendente, salvar, e na
  janela de teste mandar "olá" → resposta do provedor-agente falso; desconectar → cartão "Não
  conectada" e o atendente mostra "Provedor removido".
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(web): conectar contas do Claude e do ChatGPT e usar os modelos"`

- [ ] **Step 6: Verificação real (uma vez, manual, não bloqueia o commit)** — com o painel local,
  conectar a conta do Claude de verdade (o dono faz o login) e mandar uma mensagem na janela de
  teste; anotar no relatório se funcionou ou o que impediu. Mesmo para o ChatGPT se houver conta.
