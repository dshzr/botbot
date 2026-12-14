# Botbot — Plano 5: WhatsApp pelo QR code (Baileys)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O dono conecta um número de WhatsApp pelo QR code (ou código de pareamento) numa caixa de
entrada, e o atendente responde as conversas desse número com o mesmo pipeline do Plano 4, com
envio cuidadoso (digitando, mensagens divididas, limite por hora) e os filtros de quem o bot atende.

**Architecture:** Um serviço novo `apps/whatsapp` mantém as sessões do Baileys sempre ligadas, uma por
caixa. Ele recebe mensagens e chama `ingestInbound` (Plano 4); entrega o que a fila `outbound` manda;
e publica status e QR por eventos. O estado de autenticação do Baileys fica no Postgres,
criptografado. A API só conversa com ele pelo Valkey (comandos e eventos), nunca por HTTP direto.

**Tech Stack:** o dos Planos 1–4, mais `baileys` (versão 7.x fixada, pacote oficial `baileys` no npm —
nunca forks), `qrcode` para gerar a imagem no painel.

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§6.4 WhatsApp QR Code e "Número do
WhatsApp", §7 regras 7, 10 e 11, §10 `whatsapp_auth`, §11, §13 riscos)

**Pré-requisito:** código dos Planos 1–4 (branch próprio a partir do branch do Plano 4).

## Global Constraints

- Tudo dos Planos 1–4 continua valendo.
- **Pacote:** `baileys` oficial, versão exata no `package.json` (sem `^`), conferida a integridade
  pelo lockfile. Nada de `lotusbail` ou outros forks. Registrar a versão no relatório da Task 1.
- **Sessão criptografada:** credenciais e chaves do Baileys gravadas em `whatsapp_auth` (por caixa,
  chave/valor), cifradas com a mesma criptografia AES-256-GCM das chaves de provedor; o mapeamento
  LID ↔ número fica na mesma tabela. **Logout apaga tudo** da caixa (o Baileys não limpa sozinho).
- **O que o canal ignora sempre:** grupos (`@g.us`), status (`status@broadcast`), listas de
  transmissão, canais/newsletters, mensagens de sistema e protocolo, reações, enquetes e edições. O
  histórico sincronizado ao conectar **não** é importado.
- **Mensagens atrasadas:** só respondidas se tiverem até `stale_reply_minutes` (padrão **15**, por
  caixa); as mais antigas entram como mensagem do contato numa conversa marcada para humano ("Para
  responder").
- **Resposta pelo celular:** toda mensagem que o Botbot envia tem o id gravado em `messages.external_id`;
  uma mensagem `fromMe` com id desconhecido é resposta humana: gravada como `author: "human"`, a
  conversa vira `humano` na hora e qualquer turno pendente é cancelado (mesmo mecanismo do Plano 4).
- **Envio humanizado:** marca como lida; "digitando" por `min(8000, 1200 + 35 × caracteres)` ms com
  variação aleatória de ±25%; divide respostas acima de **700 caracteres** em pontos naturais
  (parágrafo, depois frase) com pausa aleatória de 1–3 s entre as partes; nunca intervalo fixo.
  **Limite por hora** da caixa (`max_sends_per_hour`, padrão **200**): ao atingir, as mensagens
  esperam na fila (não são descartadas) e a conversa mostra "Aguardando limite de envio".
- **Quem o bot atende** (por caixa): `todos` (padrão), `fora_dos_contatos` (usa a agenda que o Baileys
  sincroniza), `lista` (só os números cadastrados, formato E.164); mais `bloqueados` que vale sempre.
  Quem não passa no filtro: a mensagem é gravada, mas a conversa nasce `humano` e o bot nunca
  responde.
- **Status da conexão:** `aguardando_leitura`, `conectado`, `reconectando`, `desconectado`, `banido`.
  Reconexão com espera crescente (1 s, 2 s, 5 s, 15 s, 60 s, depois a cada 60 s); `loggedOut` ou
  código de banimento → para de tentar, apaga a sessão e mostra o motivo.
- **Um número por caixa;** o mesmo número em duas caixas é recusado (o segundo pareamento derruba o
  primeiro no WhatsApp).
- Testes nunca conectam no WhatsApp de verdade: o socket do Baileys é injetado por uma fábrica, e os
  testes usam um socket falso que emite os mesmos eventos.

## Review Focus

1. **Mensagem do próprio dono pelo celular** → vira resposta humana e a conversa passa para humano
   sem o bot responder em cima. Teste na Task 2.
2. **Serviço reiniciado com mensagens acumuladas** → só as de até 15 minutos geram resposta; as
   antigas vão para "Para responder". Teste na Task 2.
3. **Mensagem de grupo, status ou reação** → nada gravado, nada respondido. Teste na Task 2.
4. **Número banido ou deslogado pelo celular** → status `banido`/`desconectado` na tela, sessão
   apagada, nenhuma tentativa de reconexão em loop. Teste na Task 1.
5. **Contato aparece como LID e depois com o número** → um contato só, não dois. Teste na Task 2.

---

### Task 1: Serviço `whatsapp`, sessão no banco e ciclo de conexão

**Files:**
- Create: `apps/whatsapp/` (`src/index.ts`, `src/env.ts`, `src/session-manager.ts`, `src/auth-state.ts`,
  `src/socket-factory.ts`, `src/commands.ts`), `packages/db/src/schema/whatsapp.ts` (+ migration)
- Modify: `packages/db/src/scoped.ts` (repositório `whatsappAuth`), `packages/queue/src/index.ts`
  (canal de comandos `whatsapp:commands` e eventos), scripts de dev
- Test: `apps/whatsapp/test/{auth-state,session-manager}.test.ts`, `apps/whatsapp/test/fake-socket.ts`

**Interfaces:**
- Produces:
  - Tabela `whatsapp_auth` (`inbox_id`, `key`, `value_encrypted`, único `(inbox_id, key)`) e colunas
    em `inboxes.config` para WhatsApp: `phone`, `displayName`, `status`, `statusReason`,
    `maxSendsPerHour` (200), `staleReplyMinutes` (15), `audience: "todos" | "fora_dos_contatos" | "lista"`,
    `allowList: string[]`, `blockList: string[]`.
  - `usePostgresAuthState(deps, inboxId): Promise<{ state; saveCreds(); clear() }>` — implementa o
    contrato de estado de autenticação do Baileys (conferir a interface na versão instalada) sobre
    `whatsapp_auth`, cifrando cada valor.
  - `SessionManager` com `start(inboxId, { pairingPhone?: string })`, `stop(inboxId)`,
    `logout(inboxId)`, `status(inboxId)`; publica `whatsapp.qr { inboxId, qr }`,
    `whatsapp.pairing_code { inboxId, code }`, `inbox.updated` (status, número, nome).
  - Comandos pelo Valkey (`whatsapp:commands`): `connect`, `pair { phone }`, `disconnect`, `logout`;
    no boot, o serviço religa todas as caixas `whatsapp_qr` ativas que têm sessão.
  - `createSocket` injetável (`socket-factory.ts`) — o padrão cria o socket do Baileys com
    `syncFullHistory: false`, `markOnlineOnConnect: false`, navegador "Botbot".

- [ ] **Step 1: Testes** (socket falso) — `saveCreds` grava cifrado e um restart lê de volta; `clear`
  apaga todas as chaves da caixa; QR emitido vira evento `whatsapp.qr`; conexão aberta → `conectado`
  com número e nome; queda comum → `reconectando` com as esperas da Global Constraints (relógio
  falso); `loggedOut` → `desconectado`, sessão apagada, sem nova tentativa; código de banimento →
  `banido`; `logout` apaga a sessão; o mesmo número já conectado em outra caixa → a segunda recebe
  `desconectado` com motivo "Este número já está conectado em outra caixa".
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(whatsapp): serviço de sessões do Baileys com estado no Postgres"`

---

### Task 2: Mensagens recebidas, filtros e respostas pelo celular

**Files:**
- Create: `apps/whatsapp/src/inbound.ts`, `apps/whatsapp/src/lid.ts`, `packages/core/src/inbox-rules/audience.ts`
- Test: `apps/whatsapp/test/inbound.test.ts`, `packages/core/test/audience.test.ts`

**Interfaces:**
- Consumes: Task 1; `ingestInbound` e o cancelamento de turno do Plano 4.
- Produces:
  - `handleUpsert(deps, inboxId, event)` — filtra o que a Global Constraints manda ignorar; ignora o
    histórico (`type !== "notify"`); normaliza texto, legenda de imagem/documento, imagem e áudio
    (baixa a mídia para o `FileStore`, até 10 MB); `fromMe` com id conhecido → ignora; `fromMe` com id
    desconhecido → resposta humana (assume a conversa); mensagens mais velhas que `staleReplyMinutes`
    → gravadas e a conversa vai para humano; aplica `audienceAllows(...)`.
  - `audienceAllows(input: { audience; allowList; blockList; phone: string | null; isSavedContact: boolean }): boolean`.
  - `resolveContactId(deps, inboxId, jid: string): Promise<{ externalId: string; phone: string | null }>`
    — usa o mapeamento LID ↔ número do Baileys guardado em `whatsapp_auth`; o `externalId` é sempre o
    número quando conhecido; quando um LID ganha número depois, o contato existente é atualizado (não
    duplicado).

- [ ] **Step 1: Testes** — texto de contato → `ingestInbound` chamado uma vez; mensagem de grupo,
  `status@broadcast`, reação e edição → nada; `fromMe` com id enviado pelo Botbot → nada; `fromMe`
  desconhecido → mensagem humana e conversa `humano`; mensagem de 20 minutos atrás com limite 15 →
  gravada e conversa `humano` sem turno; `fora_dos_contatos` com contato salvo → conversa `humano`;
  número na lista de bloqueados → nunca responde; LID primeiro e depois número → um contato só;
  imagem com legenda → mídia no `FileStore` e texto = legenda.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(whatsapp): mensagens recebidas, filtros de público e respostas pelo celular"`

---

### Task 3: Envio humanizado e canal WhatsApp no pipeline

**Files:**
- Create: `apps/whatsapp/src/outbound.ts`, `packages/core/src/send-plan.ts`,
  `packages/channels/src/whatsapp.ts`
- Test: `apps/whatsapp/test/outbound.test.ts`, `packages/core/test/send-plan.test.ts`

**Interfaces:**
- Consumes: Task 1; fila `outbound` do Plano 4.
- Produces:
  - `planSend(text: string, rand: () => number): { parts: string[]; typingMs: number[]; pausesMs: number[] }`
    com as regras da Global Constraints (divisão acima de 700 caracteres em parágrafo, depois frase,
    nunca no meio de palavra; digitando proporcional com ±25%; pausas 1–3 s).
  - `whatsappChannel.deliver` — publica o pedido no Valkey para o serviço `whatsapp` e espera a
    confirmação com os ids enviados (tempo limite 60 s); grava cada parte como mensagem `out` com o
    `external_id` do WhatsApp; respeita `maxSendsPerHour` com contador por caixa no Valkey (janela
    deslizante de 1 h) e reagenda o job quando o limite está cheio, marcando a mensagem como
    "aguardando limite".
  - No serviço: marca como lida, `sendPresenceUpdate("composing")` pelo tempo planejado, envia, para o
    "digitando".

- [ ] **Step 1: Testes** — texto de 1500 caracteres com 3 parágrafos → 3 partes, nenhuma corta palavra;
  `rand` fixo dá tempos determinísticos dentro dos limites; o mesmo texto com `rand` diferente dá
  tempos diferentes (nunca fixo); 201ª mensagem na hora → reagendada, não descartada, status
  "aguardando limite"; os ids devolvidos ficam em `external_id` (e por isso não voltam como
  `fromMe` desconhecido); serviço sem resposta em 60 s → erro de envio visível com "tentar de novo".
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(whatsapp): envio humanizado com limite por hora"`

---

### Task 4: API e painel da caixa WhatsApp

**Files:**
- Create: `apps/api/src/routes/whatsapp.ts`,
  `apps/web/src/components/inboxes/{whatsapp-connect,whatsapp-status,audience-settings}.tsx`
- Modify: `apps/api/src/routes/inboxes.ts` (aceita `whatsapp_qr`), `apps/web/src/components/inboxes/channel-picker.tsx`,
  página da caixa
- Test: `apps/api/test/whatsapp.test.ts`, `e2e/tests/whatsapp.spec.ts`

**Interfaces:**
- Produces:
  - `POST /api/inboxes/:id/whatsapp/connect` · `POST …/whatsapp/pair { phone }` (E.164) ·
    `POST …/whatsapp/disconnect` · `POST …/whatsapp/logout` — publicam o comando; o QR, o código de
    pareamento e o status chegam pelo WebSocket do painel (eventos da Task 1, filtrados pelo
    workspace).
  - Tela de conexão: aviso sobre número pessoal ("Se você usar seu número pessoal, o bot vai receber
    mensagens de família e amigos. Recomendado: um número só para o bot.") e sobre risco de
    banimento; QR renovado ao vivo; alternativa "Conectar com código" (campo de telefone → código de
    8 dígitos); status com selo; número e nome conectados; configurações de limite por hora,
    mensagens atrasadas, **Quem o bot atende** (todos / fora dos meus contatos / só uma lista) e
    bloqueados; **Desconectar** e **Encerrar** (logout + arquivar).

- [ ] **Step 1: Testes** — rotas publicam o comando certo e recusam caixa de outro workspace; telefone
  inválido → 400; E2E com o serviço `whatsapp` usando o socket falso (variável só de teste
  `WHATSAPP_FAKE_SOCKET=1`): criar caixa WhatsApp, ver o QR, simular a leitura → selo "Conectado"
  com o número; mensagem simulada do contato → resposta do bot aparece em Conversas; mudar para
  "só uma lista" sem o número → a próxima mensagem fica em "Para responder".
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(web): conectar WhatsApp por QR ou código e configurar o público"`

- [ ] **Step 6: Verificação real (manual, uma vez, não bloqueia)** — com o painel local e um número de
  teste do dono, ler o QR, mandar uma mensagem de outro celular e ver a resposta; anotar o resultado
  no relatório. O dono faz a leitura do QR; nunca usar o número pessoal sem o ok dele.
