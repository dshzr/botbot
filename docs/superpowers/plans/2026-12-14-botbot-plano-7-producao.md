# Botbot — Plano 7: produção e acabamentos

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O Botbot sobe inteiro numa VPS pelo Easypanel com um Compose de produção, guarda arquivos
no MinIO, faz backup diário, mostra custo em
dinheiro dos provedores por chave e permite atualizar os CLIs das assinaturas pelo painel.

**Architecture:** Cada app ganha um Dockerfile `node:22-slim` multi-stage. Um `docker/compose.prod.yml`
liga `postgres`, `valkey`, `minio`, `ollama`, `api`, `worker`, `whatsapp` e `web`, com
migrations num serviço `migrate` que roda antes da API. O proxy do Easypanel roteia `/api/*` para a
`api` e o resto para a `web` (topologia já decidida em `docs/operacao/topologia.md`). O `FileStore`
ganha o driver S3. Sem transcrição de áudio (cancelada pelo Wellington em 15/12/2026).

**Tech Stack:** o dos Planos 1–6, mais Docker multi-stage, MinIO, `@aws-sdk/client-s3`, `pg_dump`.

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§5 Stack: execução, onde roda,
arquivos; §6.1 Multimodal — sem a parte de áudio, cancelada; §8 binário do `claude`
atualizado pelo painel; §11)

**Pré-requisito:** código dos Planos 1–6 (branch próprio a partir do branch do Plano 6).

## Global Constraints

- Tudo dos Planos 1–6 continua valendo.
- Imagens `node:22-slim` (piso `>=22.19`), multi-stage, usuário não-root, só dependências de produção
  na imagem final, `NODE_ENV=production`, `HEALTHCHECK` em cada serviço.
- **Nada de segredo nas imagens nem no Compose:** tudo por variável de ambiente do Easypanel;
  `.env.example` documenta cada uma. `SETUP_TOKEN` e `BOTBOT_MASTER_KEY` obrigatórios em produção
  (a API já recusa subir sem eles).
- **Topologia:** um domínio só; o proxy do Easypanel manda `/api/*` (inclusive WebSocket e `/widget.js`)
  para a `api` e o resto para a `web`; `TRUST_PROXY=1`; a reescrita `/api` do Next não existe em
  produção. Portas dos bancos nunca expostas para fora da rede interna.
- **Migrations** rodam num serviço `migrate` de uma vez (`restart: "no"`), e `api`, `worker` e
  `whatsapp` dependem dele terminar com sucesso.
- **Backups:** `pg_dump` diário às 03:00 no fuso do workspace padrão, comprimido, guardado no MinIO
  num bucket `backups`, mantendo **14** diários; espelho diário do bucket de arquivos; documento de
  restauração testado (restaurar num banco vazio e subir a API).
- **Arquivos:** driver S3 do `FileStore` (MinIO em produção, disco em dev continua possível por
  `FILES_DRIVER=disk|s3`); buckets privados; nada servido direto do MinIO para o navegador — a API
  serve mídia autenticada (painel) ou pelo token do visitante (widget).
- **Sem transcrição de áudio (15/12/2026):** o Wellington cancelou a transcrição no produto inteiro.
  Nada de `WHISPER_URL`, serviço `whisper`, gravador na janela de teste nem texto abaixo do áudio.
  Rulings P7-15..P7-18 anulados. A opção `multimodal.audioTranscription` sai na rodada final.
- **Custo em dinheiro:** só para provedores por chave com preço conhecido no cache de modelos
  (`priceInPerMTok`/`priceOutPerMTok`); `cost_usd = (in × preçoIn + out × preçoOut) / 1e6`; sem preço
  → nulo e a tela mostra "—"; assinatura → "assinatura".
- **Limite de turnos simultâneos** no worker: `WORKER_TURN_CONCURRENCY` (padrão **4**), para caber em
  4 vCPU/8 GB com Ollama e processos `claude`/`codex`.
- **Atualizar CLIs pelo painel:** a tela de Provedores mostra a versão instalada do `claude` e do
  `codex` e a última versão publicada; **Atualizar** instala a nova versão numa pasta de binários
  gerenciada (`<BOTBOT_DATA_DIR>/bin/<cli>/<versão>`), confere a integridade publicada pelo npm,
  troca o link ativo só depois de `--version` responder, e mantém a anterior para voltar.

## Review Focus

1. **API sobe antes das migrations** → não sobe: depende do `migrate` terminar. Teste na Task 1.
2. ~~Áudio longo demais ou formato estranho~~ → cancelado junto com a Task 3.
3. **MinIO fora do ar no envio de um anexo** → erro claro no painel, nada gravado pela metade. Teste na
   Task 2.
4. **Atualização do CLI que falha no meio** → a versão anterior continua ativa. Teste na Task 5.
5. **Backup com o banco em uso** → `pg_dump` consistente (transação única) e o arquivo restaura. Teste
   na Task 4.

---

### Task 1: Dockerfiles e Compose de produção

**Files:**
- Create: `apps/{api,worker,whatsapp,web}/Dockerfile`, `docker/compose.prod.yml`, `.dockerignore`,
  `docs/operacao/deploy-easypanel.md`
- Modify: `docs/operacao/topologia.md`, `.env.example`, `apps/web/next.config.ts` (saída `standalone`)
- Test: `scripts/smoke-prod.sh` (sobe o Compose de produção localmente, roda as migrations, confere os
  `HEALTHCHECK`, cria o dono com `SETUP_TOKEN` e faz um turno na janela de teste com o provedor
  `fake` desligado — usa um provedor `openai_compatible` falso servido por um contêiner de teste)

**Interfaces:**
- Produces: `docker compose -f docker/compose.prod.yml up` sobe tudo; `GET /api/health` (sem sessão,
  só `{ ok: true }` e versão); healthchecks de `worker` e `whatsapp` por arquivo de batimento;
  guia do Easypanel passo a passo (serviços, variáveis, domínio, roteamento por caminho, volumes).

- [ ] **Step 1:** escrever `scripts/smoke-prod.sh` com as verificações e ver falhar.
- [ ] **Step 2:** Dockerfiles, Compose, `/api/health`, saída `standalone` do Next.
- [ ] **Step 3:** `scripts/smoke-prod.sh` passa (colar a saída no relatório); `docker compose down -v`
  no fim.
- [ ] **Step 4: Commit** · `git commit -m "build: imagens e Compose de produção"`

---

### Task 2: Armazenamento S3 (MinIO)

**Files:**
- Create: `packages/files/src/s3.ts`
- Modify: `packages/files/src/index.ts` (`createFileStore(env)`), `docker/compose.dev.yml` (serviço
  `minio` opcional), apps que criam o `FileStore`
- Test: `packages/files/test/s3.test.ts` (MinIO real no Docker)

**Interfaces:**
- Produces: `createS3Store(opts: { endpoint; region; bucket; accessKeyId; secretAccessKey; forcePathStyle: true }): FileStore`;
  `createFileStore(env)` escolhe por `FILES_DRIVER`; o bucket é criado se não existir.

- [ ] **Step 1: Testes** — put/get/delete; chave inválida recusada (mesma regra do disco); MinIO
  desligado → erro com mensagem clara; upload de anexo pela API com MinIO desligado → 503 e nada
  gravado em `media_objects`.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(files): armazenamento S3 com MinIO"`

---

### Task 3: Transcrição de áudio (conversas e janela de teste) — CANCELADA

> **Cancelada pelo Wellington em 15/12/2026:** não haverá transcrição de áudio no produto. Não
> implementar nada desta seção (servidor, bolha, gravador, `audio.spec.ts`). Mantida só como histórico.

**Files:**
- Create: `packages/agent/src/audio/transcribe.ts`, `apps/web/src/components/playground/audio-recorder.tsx`
- Modify: `apps/worker/src/pipeline/conversation-turn.ts`, `apps/api/src/routes/playground.ts`,
  `apps/web/src/components/conversations/message-bubble.tsx`, `docker/compose.dev.yml` (serviço
  `whisper`)
- Test: `packages/agent/test/transcribe.test.ts`, `apps/worker/test/audio.test.ts`,
  `e2e/tests/audio.spec.ts`

**Interfaces:**
- Produces:
  - `transcribe(deps: { whisperUrl; fetch? }, input: { bytes: Uint8Array; mediaType: string; language: string }): Promise<{ text: string } | { error: "grande_demais" | "longo_demais" | "formato" | "indisponivel" }>`.
  - No worker: com `multimodal.audioTranscription`, áudio recebido vira texto antes do turno (e o
    texto fica na mensagem); sem a opção ou com erro, a resposta fixa da Global Constraints.
  - Janela de teste: botão de gravar (MediaRecorder), limite de 5 min, envia o áudio, mostra a
    transcrição na bolha e manda o texto ao turno.

- [ ] **Step 1: Testes** (servidor Whisper falso) — áudio curto → texto; 11 MB → `grande_demais`;
  servidor fora → `indisponivel` e a conversa recebe a resposta fixa; E2E: gravar no playground com
  áudio sintético (permissão de microfone falsa do Playwright) → transcrição aparece e o bot responde.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat: transcrição de áudio nas conversas e na janela de teste"`

---

### Task 4: Backups e restauração

**Files:**
- Create: `apps/worker/src/jobs/backup.ts`, `docs/operacao/backup-e-restauracao.md`,
  `scripts/restore-backup.sh`
- Test: `apps/worker/test/backup.test.ts`

**Interfaces:**
- Produces: job agendado `backup-daily` (cron 03:00) que roda `pg_dump --format=custom` numa transação
  única, envia para `backups/postgres/AAAA-MM-DD.dump` no MinIO, apaga os mais antigos que 14 dias e
  espelha o bucket de arquivos; `scripts/restore-backup.sh <data>` restaura num banco vazio.

- [ ] **Step 1: Testes** — backup com escrita concorrente gera arquivo que `pg_restore` aceita num banco
  novo e tem as linhas; 16 backups → sobram 14; falha do envio → job com erro visível no log, sem
  apagar backups antigos.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat(worker): backup diário e restauração"`

---

### Task 5: Custo em dinheiro, limite de turnos e atualização dos CLIs

**Files:**
- Create: `apps/api/src/services/cli-updates.ts`, `apps/api/src/routes/cli-updates.ts`
- Modify: `apps/worker/src/index.ts` (concorrência), `apps/api/src/routes/playground.ts` e o pipeline
  (gravar `cost_usd`), painel de passos e lista de atendentes (custo), tela de Provedores (versões e
  **Atualizar**), adaptadores do Plano 3 (resolver o binário ativo da pasta gerenciada)
- Test: `apps/api/test/cli-updates.test.ts`, `packages/agent/test/cost.test.ts`

**Interfaces:**
- Produces:
  - `costUsd(usage, model: ModelInfo | null, billing): number | null`.
  - `GET /api/subscriptions/cli` → `{ claude: { installed, latest }, codex: { installed, latest } }`;
    `POST /api/subscriptions/cli/:name/update` → instala na pasta gerenciada, confere integridade e
    `--version`, troca o link ativo; falha mantém a anterior; `POST …/rollback`.

- [ ] **Step 1: Testes** — custo com preço conhecido, sem preço (nulo) e assinatura; 10 turnos ao mesmo
  tempo com concorrência 4 → no máximo 4 rodando; atualização com pacote falso cuja integridade não
  bate → recusa e mantém a versão; atualização cujo `--version` falha → volta para a anterior.
- [ ] **Step 2–4.** · **Step 5: Commit** · `git commit -m "feat: custo por resposta, limite de turnos e atualização dos CLIs"`
