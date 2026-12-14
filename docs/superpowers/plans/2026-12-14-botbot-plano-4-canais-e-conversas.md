# Botbot — Plano 4: canais, caixas de entrada e conversas

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O atendente passa a atender gente de verdade pelo **widget** num site e por uma **página
pública** `/c/<slug>`, e o dono acompanha tudo na tela **Conversas** em tempo real, podendo assumir,
responder (com respostas rápidas), devolver ao bot e encerrar.

**Architecture:** Mensagens de qualquer canal entram por `ingestInbound` (gravação idempotente) e
empurram um job atrasado por conversa na fila `inbound` (agrupamento). O `apps/worker` roda o turno
com trava por conversa no Valkey, confere as regras antes de responder, grava a resposta e a põe na
fila `outbound`, que o canal entrega. Eventos vão por pub/sub do Valkey até um WebSocket do Fastify,
que alimenta o painel e o widget. Canais implementam uma interface em `packages/channels`, para o
WhatsApp (Plano 5) só plugar.

**Tech Stack:** o dos Planos 1–3, mais `@fastify/websocket`, pub/sub do Valkey, `esbuild` para o
bundle do widget (sem React).

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§6.1 Caixas de entrada e Segurança,
§6.3, §6.4, §6.6, §7 inteiro, "Ciclo de vida da conversa", §10, §11)

**Pré-requisito:** código dos Planos 1–3 (branch próprio a partir do branch do Plano 3).

## Global Constraints

- Tudo dos Planos 1–3 continua valendo.
- **Uma caixa aponta para um atendente** (`inboxes.attendant_id`, nulo no modo `humano`): essa é a
  fonte da verdade. O campo `config.inboxes.inboxIds` da versão do atendente deixa de ser lido; a
  seção "Caixas de entrada" do editor passa a mostrar e alterar `inboxes.attendant_id` pela API
  (decisão deste plano, para não haver duas fontes).
- **Idempotência:** chave única `(inbox_id, external_id)` em `messages`; duplicata descartada sem erro.
- **Agrupamento:** janela padrão **4 s**, configurável por caixa (`grouping_window_ms`, 1000–30000);
  job atrasado com id = id da conversa, empurrado a cada mensagem nova.
- **Trava por conversa** no Valkey com prazo **90 s** renovado a cada 30 s durante o turno; mensagem
  que chega durante um turno gera outro turno depois.
- **Antes de responder** (e de novo antes de enviar): conversa ainda `bot`; caixa em modo `bot` ou
  `bot_fora_do_horario` fora do horário; contato abaixo do limite por hora
  (`safety.maxMessagesPerContactPerHour`, contando respostas do bot na última hora); qualquer "não"
  cancela e grava o motivo em `agent_runs.skipped_reason`.
- **Modos da caixa:** `bot`, `bot_fora_do_horario`, `humano`. **Horário** é só da caixa: dias da
  semana com faixas `HH:MM–HH:MM` no fuso do workspace, mais a mensagem de fora do horário (enviada
  no máximo uma vez por conversa a cada 12 h).
- **Passagem para humano** por qualquer destes gatilhos: ferramenta `passar_para_humano`; pedido
  explícito (`safety.handoff.onExplicitRequest`, detectado pelo modelo via regra fixa do prompt que
  manda chamar `passar_para_humano` quando a pessoa pedir um humano); palavra-chave
  (`safety.handoff.keywords`, comparação sem acento e sem diferenciar maiúscula, antes de chamar o
  modelo); `afterUnknownAnswers` respostas seguidas iguais à mensagem "não sei" do atendente ou com
  handoff do turno; falha de ferramenta com `onToolFailure`; falha total do modelo (já no Plano 1).
  Efeito: conversa vira `humano`, o contato recebe o texto configurável `handoffMessage` da caixa
  (padrão "Vou chamar alguém da equipe para continuar, só um instante."), e um evento
  `conversation.handoff` dispara notificação no navegador.
- **Ciclo de vida:** `bot` → `humano` → `bot` (botão "Devolver ao bot"; volta automática depois de
  `auto_return_hours` sem resposta humana, **desligada por padrão**) → `encerrada`. Encerrar manda
  `safety.farewellMessage` se houver. Contato com conversa encerrada que escreve abre conversa nova
  conforme o modo da caixa; o contexto do bot recebe só um **resumo curto** da conversa anterior:
  as últimas 6 mensagens, cortadas em 800 caracteres no total, como dado de referência (sem chamar o
  modelo; decisão deste plano).
- **Boas-vindas:** `prompt.welcomeMessage`, se houver, é enviada uma vez no início de cada conversa
  nova atendida pelo bot, antes da primeira resposta.
- **Documentos recebidos:** `multimodal.documents = "acknowledge"` responde "Recebi o arquivo." e
  segue; `ignore` não menciona. Imagens só vão ao modelo com `multimodal.images` (como no Plano 1).
  Áudio fica para o Plano 7 (por ora: "Ainda não consigo ouvir áudios, pode escrever?").
- **Widget e página pública:** limite de **20 mensagens por visitante a cada 10 minutos** e **60 por IP
  a cada 10 minutos**; `Origin` precisa estar em `allowed_domains` da caixa (o widget sem domínios
  cadastrados só funciona na página pública); campo isca escondido contra robôs; identidade do
  visitante por token aleatório guardado no `localStorage` (enviado como cabeçalho, nunca na URL);
  textos do visitante tratados como dado não confiável. Nada de cookie de sessão do painel nas rotas
  públicas.
- **Rotas públicas** ficam em `/api/public/*` com `config.public = true` e não passam pela checagem de
  `Origin` do painel (têm a própria).
- **Mídia** (anexos do humano e do visitante, imagens) no `FileStore` do Plano 2, com
  `media_objects` (chave, tipo, tamanho); até 10 MB por arquivo; tipos imagem, PDF e áudio.
- **Tempo real:** WebSocket `/api/ws` autenticado pelo cookie de sessão (painel) e
  `/api/public/ws` autenticado pelo token do visitante; eventos `{ type, workspaceId, payload }` por
  pub/sub do Valkey; o cliente se reinscreve ao reconectar e busca o que perdeu pela API.

## Review Focus

1. **Duas mensagens seguidas em menos de 4 s** → um turno só, com as duas no mesmo bloco. Teste na
   Task 3.
2. **Humano assume enquanto o bot está pensando** → o turno é cancelado e a resposta do bot não é
   enviada (nem gravada como enviada). Teste na Task 3.
3. **Worker reinicia no meio de um turno** → a trava expira em até 90 s e a conversa volta a ser
   processada uma vez, sem resposta duplicada. Teste na Task 3.
4. **Visitante inundando o widget ou de um domínio não cadastrado** → 429 com "Muitas mensagens, espere
   um pouco" ou 403, sem gastar turno do modelo. Teste na Task 5.
5. **Caixa no modo `bot_fora_do_horario` exatamente na virada do horário** → a decisão usa a hora no
   fuso do workspace no momento da checagem antes do envio. Teste na Task 2.

---

### Task 1: Tabelas de caixas, contatos, conversas, mensagens e respostas rápidas

**Files:**
- Create: `packages/db/src/schema/{inboxes,conversations,quick-replies,media}.ts`, migration nova
- Modify: `packages/db/src/schema/{index,runs}.ts`, `packages/db/src/scoped.ts`
- Test: `packages/db/test/conversations.test.ts`

**Interfaces:**
- Produces:
  - `inboxes` (`name`, `channel: "widget" | "pagina_publica" | "whatsapp_qr"`, `mode: "bot" | "bot_fora_do_horario" | "humano"`,
    `attendant_id` nulo, `status: "ativa" | "encerrada"`, `schedule jsonb` `{ days: { [0..6]: { start: "HH:MM"; end: "HH:MM" }[] } }`,
    `out_of_hours_message`, `handoff_message`, `grouping_window_ms` (4000), `auto_return_hours` nulo,
    `config jsonb` por canal (widget: cor, posição, mensagem inicial, `allowedDomains`; página:
    `slug` único global, título, descrição; WhatsApp: no Plano 5), `public_key` (aleatório, único).
  - `contacts` (`inbox_id`, `external_id`, `name`, `phone` nulo, `notes`, `first_seen_at`,
    `last_seen_at`; único `(inbox_id, external_id)`).
  - `conversations` (`inbox_id`, `contact_id`, `attendant_id` nulo, `state: "bot" | "humano" | "encerrada"`,
    `last_activity_at`, `last_message_from: "contact" | "bot" | "human"`, `unknown_streak`,
    `out_of_hours_sent_at` nulo, `closed_at` nulo, `handoff_reason` nulo).
  - `messages` (`conversation_id`, `inbox_id`, `direction: "in" | "out"`, `author: "contact" | "bot" | "human" | "system"`,
    `kind: "text" | "image" | "audio" | "document"`, `text`, `media_id` nulo, `external_id` nulo,
    `send_status: "pendente" | "enviada" | "erro"` nulo, `send_error`, `agent_run_id` nulo; único
    `(inbox_id, external_id)` quando `external_id` não é nulo).
  - `quick_replies` (`shortcut` único por workspace, `title`, `text`).
  - `media_objects` (`file_key`, `media_type`, `size_bytes`, `filename`).
  - `agent_runs` ganha `conversation_id` nulo e `skipped_reason` nulo.
  - Repositórios em `scoped`: `inboxes.{list(filters), get, getByPublicKey*, insert, update}`,
    `contacts.{upsertByExternalId, get, update}`, `conversations.{list(filters), get, openFor(contactId), insert, setState, touch}`,
    `messages.{insertInbound (devolve null na duplicata), insertOutbound, listFor(conversationId, { before?, limit }), setSendStatus}`,
    `quickReplies.{list, insert, update, remove}`, `media.{insert, get}`. `getByPublicKey` e
    `getBySlug` são as **únicas** consultas sem workspace (rotas públicas) e ficam fora de `scoped`
    em `packages/db/src/public.ts`, devolvendo só `{ id, workspaceId, channel, config, status }`.
  - Filtros de conversa: `para_responder` (`state = humano` e `last_message_from = contact`), `com_bot`,
    `todas` (não encerradas), `encerradas`; busca por nome, telefone ou texto das mensagens.

- [ ] **Step 1: Testes** — duplicata `(inbox, external_id)` devolve `null`; `openFor` acha a conversa
  aberta e ignora encerradas; os quatro filtros e a busca; isolamento entre workspaces em todos os
  repositórios; `getByPublicKey` só acha caixa `ativa`; atalho de resposta rápida repetido no mesmo
  workspace → erro.
- [ ] **Step 2–4:** ver falhar, implementar, ver passar.
- [ ] **Step 5: Commit** · `git commit -m "feat(db): caixas, contatos, conversas, mensagens e respostas rápidas"`

---

### Task 2: Regras puras de atendimento

**Files:**
- Create: `packages/core/src/inbox-rules/{schedule,gates,handoff,lifecycle,quick-reply}.ts`
- Test: `packages/core/test/inbox-rules.test.ts`

**Interfaces:**
- Produces (funções puras, sem banco):
  - `isWithinSchedule(schedule, timezone: string, at: Date): boolean`.
  - `shouldBotReply(input: { mode; withinSchedule: boolean; conversationState; repliesLastHour: number; maxPerHour: number }): { ok: true } | { ok: false; reason: "conversa_com_humano" | "caixa_modo_humano" | "dentro_do_horario_humano" | "limite_por_hora" | "conversa_encerrada" }`.
  - `keywordHandoff(text: string, keywords: string[]): string | null` (normaliza acento e caixa,
    casa palavra inteira).
  - `nextUnknownStreak(prev: number, turn: { replyText: string; unknownAnswerMessage: string; handoff: boolean }): number`
    e `unknownStreakTriggers(streak, afterUnknownAnswers): boolean`.
  - `previousConversationSummary(messages: { author; text }[]): string | null` (últimas 6, até 800
    caracteres).
  - `renderQuickReply(text: string, contact: { name: string | null }): string` (`{{nome}}` = primeiro
    nome, `{{nome_completo}}`; sem nome → variável vira vazio e espaços duplos somem).

- [ ] **Step 1: Testes** — horário 08:00–18:00 em `America/Sao_Paulo`: 17:59:59 dentro, 18:00:00 fora,
  domingo sem faixa fora; virada de dia com faixa 22:00–02:00; `shouldBotReply` para cada motivo;
  "Quero falar com ATENDENTE" casa `atendente`, "atendentes" não casa "atendente"? (decidir: casa
  palavra inteira, então não casa — teste fixa isso); sequência de "não sei" com limite 2 dispara no
  segundo; resumo com 10 mensagens traz só as 6 últimas e respeita 800 caracteres; `{{nome}}` com
  "Maria Souza" vira "Maria".
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(core): regras de horário, envio, passagem para humano e respostas rápidas"`

---

### Task 3: Pipeline de mensagens no worker

**Files:**
- Create: `packages/channels/` (`@botbot/channels`: `src/types.ts`, `src/registry.ts`),
  `apps/worker/src/pipeline/{ingest,inbound-job,conversation-turn,outbound-job,lock,events}.ts`
- Modify: `packages/queue/src/index.ts` (filas `inbound`, `outbound`, `conversation-timers`),
  `apps/worker/src/index.ts`
- Test: `apps/worker/test/pipeline.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `runTurn` (Plano 1, com `signal`), `prepareKnowledge` (Plano 2), provedores
  (Planos 1 e 3).
- Produces:
  - `interface Channel { kind: InboxChannel; deliver(input: { inbox; conversation; contact; message: { text: string; mediaId: string | null } }): Promise<{ externalId: string | null }> }`
    e `registerChannel(channel)`, `getChannel(kind)`. Widget e página entregam publicando o evento
    (o visitante recebe pelo WebSocket público); WhatsApp no Plano 5.
  - `ingestInbound(deps, input: { inboxId; externalId; contact: { externalId; name; phone? }; kind; text; mediaId?; receivedAt: Date }): Promise<{ duplicate: boolean; conversationId: string }>`
    — grava contato, abre ou reutiliza conversa, grava a mensagem, publica `message.created`,
    agenda o job `inbound` atrasado (id = conversa) se a conversa estiver com o bot.
  - Job `inbound { conversationId }` → pega a trava; junta as mensagens do contato desde a última
    resposta do bot; aplica palavra-chave (handoff sem chamar o modelo); manda boas-vindas se for o
    início; roda o turno (histórico pelo orçamento do Plano 1, resumo da conversa anterior como
    `extraContext`, FAQ, ferramentas); aplica handoff, encerramento, sequência de "não sei" e falha
    de ferramenta; confere `shouldBotReply` de novo; grava `agent_runs` (com `conversation_id`) e a
    mensagem de saída `pendente`; enfileira `outbound`. Se a conversa mudar para `humano` durante o
    turno (evento `conversation.state` ouvido pelo worker), aborta o `runTurn` pelo `signal` e não
    grava resposta.
  - Job `outbound { messageId }` → `getChannel(...).deliver`, marca `enviada` ou `erro` (3 tentativas
    com espera), publica `message.updated`.
  - Fila `conversation-timers`: volta automática ao bot (`auto_return_hours`).
  - `publishEvent(valkey, event)` / `subscribeEvents(valkey, handler)` com os tipos de evento
    `message.created`, `message.updated`, `conversation.updated`, `conversation.handoff`, `inbox.updated`.

- [ ] **Step 1: Testes** (Postgres e Valkey reais, provedor `fake`, canal falso que registra entregas,
  janela de agrupamento de 200 ms nos testes) — duas mensagens a 100 ms viram um turno com as duas;
  duplicata não gera turno; palavra-chave "humano" → conversa `humano`, contato recebe a mensagem de
  passagem, modelo não é chamado; humano assume durante um turno `#lento` → nenhuma resposta do bot
  gravada; trava presa de um worker morto expira e a conversa é processada uma vez só; limite por
  hora atingido → `skipped_reason = "limite_por_hora"` e nada enviado; caixa fora do horário no modo
  `bot_fora_do_horario`... dentro do horário → não responde, e fora → responde; duas respostas "não
  sei" seguidas com limite 2 → handoff; falha da entrega → mensagem `erro` depois de 3 tentativas;
  boas-vindas enviadas só na primeira mensagem; conversa encerrada + nova mensagem → conversa nova
  com o resumo da anterior no contexto.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(worker): pipeline de mensagens com agrupamento, trava e regras de envio"`

---

### Task 4: Tempo real

**Files:**
- Create: `apps/api/src/routes/ws.ts`, `apps/api/src/realtime/hub.ts`
- Modify: `apps/api/src/server.ts`
- Test: `apps/api/test/ws.test.ts`

**Interfaces:**
- Consumes: `subscribeEvents` (Task 3), sessão do Plano 1.
- Produces: `GET /api/ws` (upgrade) — exige sessão válida (cookie) e `Origin` igual a `WEB_URL`;
  entrega só eventos do workspace da sessão; ping a cada 25 s. `GET /api/public/ws?inbox=<publicKey>`
  com o token do visitante no primeiro quadro (`{ type: "auth", token }`), entrega só eventos da
  conversa daquele visitante. Hub único por processo, uma inscrição no Valkey.

- [ ] **Step 1: Testes** — sem cookie → recusa; workspace A não recebe evento do B; visitante só
  recebe mensagens da própria conversa; `Origin` errado → recusa; ao fechar, a inscrição é removida.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(api): eventos em tempo real por WebSocket"`

---

### Task 5: Canal widget e página pública (API e script)

**Files:**
- Create: `apps/api/src/routes/public-chat.ts`, `apps/api/src/services/visitor-limits.ts`,
  `apps/widget/` (`src/widget.ts`, `src/page.ts`, `build.mjs`), `packages/channels/src/web-chat.ts`
- Modify: `apps/api/src/server.ts` (servir `/widget.js` e `/api/public/*`)
- Test: `apps/api/test/public-chat.test.ts`, `apps/widget/test/widget.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/public/chat/:publicKey/session` → `{ visitorToken, conversationId | null, inbox: { title, color, position, greeting } }`
    (cria o contato com `external_id` = hash do token).
  - `POST /api/public/chat/:publicKey/messages { text, website }` (cabeçalho `X-Visitor-Token`;
    `website` é o campo isca: preenchido → 204 sem gravar) → chama `ingestInbound`; limites da Global
    Constraints com 429 `muitas_mensagens`; `Origin` fora de `allowedDomains` → 403
    `dominio_nao_permitido` (página pública aceita o próprio domínio do painel).
  - `GET /api/public/chat/:publicKey/messages?after=` → mensagens da conversa do visitante.
  - `GET /api/public/page/:slug` → dados da página pública.
  - `/widget.js` — bundle sem React (< 40 KB gzip): botão flutuante, janela de chat, reconexão do
    WebSocket público, token no `localStorage`, textos escapados (nada de `innerHTML` com texto do
    servidor). `page.ts` usa o mesmo código em tela cheia.
  - Canal `webChatChannel` (`widget` e `pagina_publica`) cujo `deliver` publica o evento.

- [ ] **Step 1: Testes** — sessão e mensagem com `Origin` permitido → 201 e turno agendado; domínio não
  cadastrado → 403; 21ª mensagem do mesmo visitante em 10 min → 429 sem turno; isca preenchida → 204
  e nada gravado; visitante não lê mensagens de outra conversa; o widget renderiza `<img onerror>`
  enviado pelo servidor como texto (teste com jsdom ou happy-dom); bundle gerado abaixo de 40 KB gzip.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(widget): widget e página pública com limites e proteção contra robôs"`

---

### Task 6: API de caixas, conversas e respostas rápidas

**Files:**
- Create: `apps/api/src/routes/{inboxes,conversations,quick-replies,media}.ts`,
  `apps/api/src/services/conversations.ts`
- Test: `apps/api/test/{inboxes,conversations,quick-replies}.test.ts`

**Interfaces:**
- Produces:
  - `GET /api/inboxes?channel=&mode=&target=atendente|humano&status=ativa|encerrada&q=` · `POST /api/inboxes`
    (`widget` ou `pagina_publica` neste plano; `whatsapp_qr` → 400 `canal_indisponivel` até o Plano 5)
    · `GET/PATCH /api/inboxes/:id` (modo, atendente, horário, mensagens, agrupamento, volta
    automática, config do canal; `slug` validado `[a-z0-9-]{3,40}` e único) · `POST /api/inboxes/:id/close`
    · `GET /api/inboxes/:id/snippet` → trecho `<script>` do widget.
  - `GET /api/attendants/:id/inboxes` e `PUT /api/attendants/:id/inboxes { inboxIds }` (altera
    `inboxes.attendant_id`; caixa de outro workspace → 404).
  - `GET /api/conversations?filter=&q=&cursor=` · `GET /api/conversations/:id` (com contato e as
    últimas 50 mensagens; `?before=` para paginar; passos do bot por mensagem via `agent_run_id`) ·
    `POST /api/conversations/:id/assume` · `POST …/return-to-bot` · `POST …/close` ·
    `POST …/messages { text, mediaId? }` (resposta humana: grava, passa para `humano` se estava com o
    bot e cancela turno pendente, enfileira `outbound`) · `POST …/messages/:messageId/retry` ·
    `PATCH /api/contacts/:id { name, notes }`.
  - `POST /api/media` (multipart, ≤ 10 MB, imagem/PDF/áudio; exceção explícita na checagem de
    content-type) → `{ id }`; `GET /api/media/:id` (só o workspace dono).
  - `GET/POST/PATCH/DELETE /api/quick-replies`.

- [ ] **Step 1: Testes** — CRUD e filtros de caixas; `whatsapp_qr` recusado; slug repetido → 409;
  `PUT …/inboxes` muda o atendente da caixa; assumir → `humano` e evento publicado; resposta humana
  numa conversa com o bot → passa para `humano`; devolver ao bot; encerrar manda a despedida;
  retry de mensagem com erro; isolamento (404) em todas as rotas; upload de 11 MB → 413.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(api): caixas de entrada, conversas, mídia e respostas rápidas"`

---

### Task 7: Painel — Caixas de entrada e caixas no atendente

**Files:**
- Create: `apps/web/src/app/(app)/caixas/{page.tsx,[id]/page.tsx}`,
  `apps/web/src/components/inboxes/{connect-dialog,channel-picker,widget-settings,page-settings,schedule-editor,mode-select}.tsx`
- Modify: `apps/web/src/components/nav-items.ts`,
  `apps/web/src/components/attendant-editor/inboxes-section.tsx`
- Test: `e2e/tests/inboxes.spec.ts`

**Interfaces:**
- Produces: lista com busca, filtros canal/destino/modo e abas **Em uso** / **Encerradas**;
  **Conectar caixa de entrada** abre a escolha de canal (Widget e Página pública ativos; WhatsApp QR
  "no próximo plano" desabilitado; Instagram, E-mail, Telegram, WhatsApp oficial, Z-API, UAZAPI e
  Evolution "Em breve"); página da caixa com modo, atendente, horário (editor por dia com faixas),
  mensagens (fora do horário, passagem para humano), agrupamento, volta automática, config do canal,
  trecho de código copiável (widget) e link da página pública; **Encerrar** com confirmação. Seção
  "Caixas de entrada" do editor do atendente lista as caixas e permite ligar/desligar.

- [ ] **Step 1: Teste E2E** — criar caixa Widget com o atendente "Loja", domínio `localhost`, copiar o
  trecho; criar Página pública com slug `loja` e abrir `/c/loja`; mudar o modo para `humano`;
  ligar a caixa pelo editor do atendente.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(web): telas de caixas de entrada"`

---

### Task 8: Painel — Conversas

**Files:**
- Create: `apps/web/src/app/(app)/conversas/page.tsx`,
  `apps/web/src/components/conversations/{conversation-list,thread,message-bubble,bot-steps,composer,quick-reply-menu,contact-sheet,emoji-picker}.tsx`,
  `apps/web/src/lib/realtime.ts`, `apps/web/src/app/c/[slug]/page.tsx` (página pública, fora do
  layout do painel)
- Test: `e2e/tests/conversations.spec.ts`

**Interfaces:**
- Consumes: Tasks 4–6.
- Produces: lista à esquerda (filtros **Para responder**, **Com o bot**, **Todas**, **Encerradas**,
  busca, contador de "Para responder" no menu); conversa à direita (mensagens com mídia, autor
  bot/humano/contato, passos do bot recolhidos, botões **Assumir**, **Devolver ao bot**, **Encerrar**,
  erro de envio com **Tentar de novo**); campo de resposta com `/` abrindo respostas rápidas
  (renderizadas com o nome do contato), anexo e emoji; digitar numa conversa com o bot mostra
  "Ao enviar, você assume a conversa"; ficha do contato (nome editável, telefone, canal, primeira e
  última interação, notas); tudo atualizado pelo WebSocket; notificação do navegador em
  `conversation.handoff` (pedindo permissão na primeira vez). Página `/c/[slug]` carrega o chat em
  tela cheia.

- [ ] **Step 1: Teste E2E** (worker rodando, provedor `fake`) — visitante escreve em `/c/loja` → a
  conversa aparece em "Com o bot" e a resposta do bot chega ao visitante; visitante escreve
  "quero falar com humano" (palavra-chave cadastrada) → conversa vai para "Para responder"; o dono
  digita `/pix`, escolhe a resposta rápida, envia → o visitante recebe; **Devolver ao bot** →
  próxima mensagem do visitante é respondida pelo bot; **Encerrar** → visitante recebe a despedida.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(web): tela de conversas em tempo real"`

---

### Task 9: Painel — Modelos (respostas rápidas)

**Files:**
- Create: `apps/web/src/app/(app)/modelos/page.tsx`, `apps/web/src/components/quick-replies/*`
- Modify: `apps/web/src/components/nav-items.ts`
- Test: `e2e/tests/quick-replies.spec.ts`

**Interfaces:**
- Produces: lista de respostas rápidas (atalho, título, texto com prévia das variáveis
  `{{nome}}`/`{{nome_completo}}`), criar/editar/excluir; aba **Templates de WhatsApp** desabilitada
  com "Disponível com o WhatsApp oficial".

- [ ] **Step 1: Teste E2E** — criar `/pix` "Pagamento" "Oi {{nome}}, aceitamos Pix." → aparece na
  lista com a prévia "Oi Maria, aceitamos Pix."; atalho repetido → mensagem de erro; aba de templates
  desabilitada.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(web): respostas rápidas"`
