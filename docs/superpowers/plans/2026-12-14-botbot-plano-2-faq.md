# Botbot — Plano 2: FAQ de Atendimento

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O dono cria FAQs com perguntas e respostas e com fontes (PDF, DOCX, TXT, MD e páginas
web), o Botbot indexa tudo em segundo plano, e o atendente passa a responder com base nesses
trechos — na janela de teste, mostrando quais trechos usou.

**Architecture:** O upload e o cadastro passam pela `api`, que grava o arquivo num armazenamento de
arquivos e põe um job na fila. Um novo `apps/worker` (BullMQ sobre o Valkey que já sobe no Compose)
extrai o texto, divide em pedaços, gera embeddings e grava em `knowledge_chunks` (pgvector + busca
textual em português). A cada turno, o núcleo do atendente recebe os trechos mais relevantes como
dados de referência e a ferramenta `buscar_faq`.

**Tech Stack:** o do Plano 1, mais BullMQ, pgvector (HNSW), `tsvector` do Postgres em português,
Ollama com `bge-m3` (embeddings sem chave), `embedMany` do AI SDK 7, `@fastify/multipart`, e
bibliotecas de extração de PDF/DOCX/HTML à escolha do construtor (spec §12).

**Spec:** `docs/superpowers/specs/2026-12-14-atendentes-design.md` (§6.2, §7 passos 5–6, §8
"Embeddings", §9, §10, §11)

**Pré-requisito:** o código do Plano 1 (branch `plano-1-fundacao-e-atendentes`, com a rodada final
de correções). Este plano roda num branch próprio criado a partir dele.

## Global Constraints

- Tudo do Plano 1 continua valendo: Node `>=22.19`, pnpm + Turborepo, Biome, TypeScript estrito ESM
  com imports `.ts`, `scoped(db, workspaceId)` em toda consulta de domínio (operadores do Drizzle
  importados de `@botbot/db`), segredos só criptografados, pino com redação, textos em pt-BR, UI
  shadcn no estilo Apple da nota
  `/Users/wellington/Documents/wellingtonvault/Geral/Design system iOS 27 (Liquid Glass) para web.md`,
  APIs de biblioteca conferidas na versão instalada.
- Toda tabela nova tem `id` (UUID v7), `workspace_id`, `created_at`, `updated_at`.
- **Embeddings com dimensão fixa 1024** na coluna `knowledge_chunks.embedding vector(1024)`
  (decisão deste plano: um índice HNSW exige dimensão fixa). Só entram modelos que devolvem 1024
  números ou aceitam reduzir para 1024 (`bge-m3` nativo; OpenAI `text-embedding-3-*` com
  `dimensions: 1024`; Google com `outputDimensionality: 1024`; endpoint compatível só se devolver
  1024). Cada pedaço grava `embedding_model`; trocar o modelo reindexa tudo (spec §8).
- **Padrão sem chave:** contêiner `ollama` no Compose com `bge-m3`, acessado pela API compatível com
  OpenAI em `OLLAMA_URL` (padrão `http://127.0.0.1:11434/v1`).
- Pedaços de **~800 tokens com sobreposição de ~100**, respeitando títulos e parágrafos; estimativa
  de tokens `ceil(caracteres/4)` (a mesma do Plano 1). Pergunta e resposta manual = **um pedaço**
  (pergunta + variações + resposta) (spec §9).
- Busca **híbrida**: vetorial (cosseno, HNSW) + `websearch_to_tsquery('portuguese', …)`, combinadas
  por **ranking recíproco** com `k = 60`, corte por pontuação mínima (spec §9).
- Tipos aceitos no upload: `application/pdf`, DOCX, `text/plain`, `text/markdown`; até **20 MB** por
  arquivo. Página web: só `http(s)`, resposta até **5 MB**, `text/html` ou `text/plain`, sem
  redirecionar para endereço interno.
- **Buscar uma URL do dono bloqueia rede privada e loopback**, além de metadados e link-local
  (mais estrito que o guard de provedores, que libera rede privada por causa do Ollama).
- O texto das fontes é **conteúdo externo**: entra no modelo só como dado de referência
  delimitado, nunca como instrução, com os delimitadores neutralizados (inclusive variações com
  espaço, como `< /referencia`).
- Arquivos originais ficam num armazenamento com interface `FileStore`; neste plano só o driver de
  disco local (`FILES_DIR`, padrão `./.data/files`, fora do git). O driver S3/MinIO é do Plano 7.
- A aba **AutoLearn** aparece desabilitada com "Em breve" (não-objetivo da v1).
- **Embedder falso para testes:** com `NODE_ENV=test` e `EMBEDDINGS_FAKE=1`, a API e o worker usam o
  embedder `fake` da Task 3 no lugar de qualquer alvo configurado (qualquer nome de modelo vale; o
  vetor depende do modelo e do texto). Fora de `NODE_ENV=test` essa variável é recusada na
  inicialização. É o que os testes de integração e o E2E usam.
- **Quais FAQs um atendente consulta** fica em `config.knowledge.faqIds` da versão do atendente (já
  existe desde o Plano 1), e não numa tabela `attendant_faqs`: assim a escolha é versionada junto com
  o resto da configuração.

## Review Focus

1. **PDF escaneado, sem texto** → a fonte fica com status `erro` e o motivo "Não achei texto neste
   arquivo (parece uma imagem escaneada)", nunca `pronto` com zero pedaços. Teste na Task 4.
2. **Fonte ou FAQ apagado enquanto indexa** → o worker termina sem erro e não deixa pedaço órfão.
   Teste na Task 4.
3. **Serviço de embeddings fora do ar** (Ollama sem o modelo baixado, chave inválida) → a fonte vai
   para `erro` com motivo legível; no turno, a busca falha sem derrubar a resposta e o passo mostra
   "busca no FAQ indisponível". Testes nas Tasks 4 e 6.
4. **URL que aponta para rede interna, página enorme ou arquivo que não é HTML** → recusa com
   motivo (`url_nao_permitida`, `pagina_grande_demais`, `tipo_nao_suportado`), sem baixar nada além
   do limite. Teste na Task 4.
5. **FAQ de outro workspace** num atendente ou numa busca → nunca devolve trecho alheio; o `PUT` do
   atendente recusa `faqIds` que não são do workspace. Testes nas Tasks 1, 5 e 7.

---

### Task 1: Tabelas do FAQ e repositórios isolados

**Files:**
- Create: `packages/db/src/schema/knowledge.ts`, migration nova em `packages/db/migrations/`
- Modify: `packages/db/src/schema/index.ts`, `packages/db/src/schema/workspaces.ts`,
  `packages/db/src/scoped.ts`
- Test: `packages/db/test/knowledge.test.ts`

**Interfaces:**
- Consumes: `scoped`, `newId`, `createDb`, helper `@botbot/db/testing` (Plano 1).
- Produces:
  - Tabelas `faqs` (`name`), `faq_entries` (`faq_id`, `question`, `variations text[]`, `answer`),
    `knowledge_sources` (`faq_id`, `kind: "file" | "url"`, `title`, `url`, `file_key`, `media_type`,
    `size_bytes`, `status: "na_fila" | "processando" | "pronto" | "erro"`, `error`, `chunk_count`,
    `indexed_at`), `knowledge_chunks` (`faq_id`, `source_id` nulo, `entry_id` nulo, `ord`, `text`,
    `title`, `page` nulo, `tokens`, `embedding vector(1024)` nulo, `embedding_model` nulo, `tsv`
    gerado `to_tsvector('portuguese', coalesce(title,'') || ' ' || text)`). Índices: HNSW
    `vector_cosine_ops` em `embedding`, GIN em `tsv`. Apagar FAQ apaga entradas, fontes e pedaços;
    apagar fonte ou entrada apaga seus pedaços (cascade).
  - `workspaces` ganha `embedding_provider_id` (nulo = Ollama local), `embedding_model` (padrão
    `bge-m3`).
  - `scoped(db, ws).faqs.{list(q?), get, insert, update, remove}`;
    `.faqEntries.{listFor(faqId), get, insert, update, remove}`;
    `.knowledgeSources.{listFor(faqId), get, insert, update, remove}`;
    `.knowledgeChunks.{replaceForSource(sourceId, chunks), replaceForEntry(entryId, chunk), countFor(faqId)}`;
    `.knowledge.hybridSearch(...)` fica na Task 5. Inserir entrada, fonte ou pedaço com `faq_id` de
    outro workspace lança erro (mesmo padrão de `attendantVersions.insert`).
  - `.faqs.ownedIds(ids: string[]): Promise<string[]>` — devolve só os ids do workspace.

- [ ] **Step 1: Testes** — criar FAQ, entrada e fonte e ler de volta; `faqs.list("ven")` filtra por
  nome sem diferenciar maiúscula; apagar o FAQ apaga entradas, fontes e pedaços; `replaceForSource`
  troca os pedaços de uma fonte numa transação (os antigos somem); workspace B não lista nem lê nada
  do A; `faqEntries.insert` com `faqId` do workspace B lança; `ownedIds([idA, idB])` no A devolve
  `[idA]`; a coluna `tsv` é preenchida sozinha (consulta com `websearch_to_tsquery('portuguese',
  'horário')` acha o pedaço "Nosso horário de atendimento").
- [ ] **Step 2: Ver falhar** · `pnpm --filter @botbot/db test`
- [ ] **Step 3: Implementar** o esquema, gerar a migration com drizzle-kit (conferir que ela cria a
  extensão `vector` se ainda não existir e os dois índices) e os repositórios.
- [ ] **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(db): tabelas do FAQ com pedaços vetoriais e busca textual"`

---

### Task 2: Extração de texto e divisão em pedaços

**Files:**
- Create: `packages/knowledge/` (`package.json` `@botbot/knowledge`, `src/index.ts`,
  `src/extract.ts`, `src/chunk.ts`, `src/html.ts`)
- Test: `packages/knowledge/test/{extract,chunk}.test.ts`, fixtures em `packages/knowledge/test/fixtures/`
  (um PDF de 2 páginas com texto, um PDF só com imagem, um DOCX com títulos, um MD, um HTML com
  menu, rodapé e script)

**Interfaces:**
- Produces:
  - `type Section = { title: string | null; page: number | null; text: string }`
  - `extractText(input: { bytes: Uint8Array; mediaType: string; filename: string }): Promise<Section[]>`
    — PDF guarda o número da página; DOCX e MD usam os títulos como `title`; TXT é uma seção.
    Lança `ExtractError` com `code: "sem_texto" | "tipo_nao_suportado" | "arquivo_corrompido"`.
  - `htmlToSections(html: string, baseTitle: string | null): Section[]` — tira `script`, `style`,
    `nav`, `header`, `footer`, `aside` e formulários; usa `<title>` e `h1–h3` como títulos.
  - `chunkSections(sections: Section[], opts?: { targetTokens?: number; overlapTokens?: number }): Chunk[]`
    com `type Chunk = { ord: number; title: string | null; page: number | null; text: string; tokens: number }`;
    padrão 800/100.
  - `entryToChunk(entry: { question: string; variations: string[]; answer: string }): Chunk`
    → texto `Pergunta: …\nTambém perguntam: …; …\nResposta: …`.
  - `estimateTokens(text: string): number` local, com a mesma regra `ceil(caracteres/4)` do Plano 1
    (o pacote não depende de `@botbot/agent`).

- [ ] **Step 1: Testes** — PDF de 2 páginas → seções com `page` 1 e 2; PDF só com imagem →
  `ExtractError("sem_texto")`; DOCX → títulos viram `title`; HTML → o texto do menu, rodapé e script
  não aparece, o `<title>` vira título; arquivo `.exe` com media type estranho →
  `tipo_nao_suportado`; texto de ~3000 tokens → pedaços de no máximo ~900 tokens, cada um
  começando com ~100 tokens do fim do anterior, sem cortar no meio de uma palavra; um título curto
  seguido de parágrafos fica no mesmo pedaço que o primeiro parágrafo; `entryToChunk` produz um
  pedaço só com pergunta, variações e resposta.
- [ ] **Step 2: Ver falhar** · `pnpm --filter @botbot/knowledge test`
- [ ] **Step 3: Implementar** escolhendo e fixando as bibliotecas (registrar a escolha e a licença no
  relatório; nada de binário nativo que exija compilação na imagem `node:22-slim`).
- [ ] **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(knowledge): extração de PDF, DOCX, MD, TXT e HTML e divisão em pedaços"`

---

### Task 3: Embeddings e Ollama local

**Files:**
- Create: `packages/knowledge/src/embedder.ts`
- Modify: `docker/compose.dev.yml` (serviço `ollama` e serviço único `ollama-pull` que baixa o
  `bge-m3` e sai), `.env.example` (`OLLAMA_URL`), `README.md` (tempo do primeiro download),
  `packages/agent/src/providers/ssrf.ts` (modo estrito)
- Test: `packages/knowledge/test/embedder.test.ts`, `packages/agent/test/ssrf.test.ts`

**Interfaces:**
- Consumes: `ProviderRecord`, `createGuardedFetch`/dispatcher de `ssrf.ts` (Plano 1).
- Produces:
  - `EMBEDDING_DIMS = 1024`
  - `type EmbeddingTarget = { kind: "ollama-local"; model: string } | { kind: "provider"; provider: ProviderRecord; model: string }`
  - `createEmbedder(target: EmbeddingTarget, opts: { nodeEnv: NodeEnv; ollamaUrl: string }): Embedder`
    com `type Embedder = { model: string; embed(texts: string[]): Promise<number[][]> }` — usa
    `embedMany` do AI SDK 7 em lotes de 32; OpenAI com `dimensions: 1024`; Google com
    `outputDimensionality: 1024`; `openai-compatible` e Ollama pelo provedor compatível; tipo `fake`
    (só `nodeEnv: "test"`) devolve vetores determinísticos derivados do texto (mesmo texto → mesmo
    vetor; textos que compartilham palavras ficam mais próximos). Vetor com tamanho diferente de
    1024 → `EmbeddingError("dimensao_errada")`; falha de rede ou 4xx/5xx →
    `EmbeddingError("indisponivel")` com mensagem sem segredo. Anthropic e OpenRouter →
    `EmbeddingError("sem_suporte")`.
  - Em `ssrf.ts`: opção `{ allowPrivate: false }` em `createGuardedFetch`/dispatcher, que passa a
    recusar também 10/8, 172.16/12, 192.168/16, 127/8, `::1`, fc00::/7 e `localhost`. O padrão
    continua liberando rede privada (provedores, Ollama).

- [ ] **Step 1: Testes** — embedder `fake`: `embed(["a","a","b"])` dá 3 vetores de 1024, os dois
  primeiros iguais; servidor local que devolve vetores de 768 → `dimensao_errada`; servidor que
  devolve 401 com a chave no corpo → `indisponivel` e a chave não aparece na mensagem; 70 textos
  geram 3 chamadas (lotes de 32); `fake` com `nodeEnv: "production"` lança; guard estrito recusa
  `http://192.168.0.10/` e `http://localhost/`, e o guard padrão continua aceitando
  `http://127.0.0.1:11434`.
- [ ] **Step 2: Ver falhar.**
- [ ] **Step 3: Implementar.** No Compose: `ollama` (imagem oficial, porta só em `127.0.0.1:11434`,
  volume próprio) e `ollama-pull` (`depends_on` saudável, roda `ollama pull bge-m3`, `restart: "no"`).
  Conferir na doc instalada do AI SDK o nome exato das opções de dimensão de cada provedor.
- [ ] **Step 4: Ver passar** e, uma vez, `pnpm db:up` seguido de uma chamada real ao `bge-m3`
  local devolvendo 1024 números (colar a saída no relatório).
- [ ] **Step 5: Commit** · `git commit -m "feat(knowledge): embeddings com Ollama local e provedores por chave"`

---

### Task 4: Fila, armazenamento de arquivos e worker de indexação

**Files:**
- Create: `packages/queue/` (`@botbot/queue`: `src/index.ts` com conexão, nomes e payloads Zod),
  `packages/files/` (`@botbot/files`: `FileStore` e driver de disco), `apps/worker/`
  (`src/index.ts`, `src/env.ts`, `src/jobs/index-source.ts`, `src/jobs/index-entry.ts`,
  `src/jobs/reindex-workspace.ts`, `src/fetch-page.ts`)
- Modify: `turbo.json`/scripts de dev para subir o worker, `.env.example` (`FILES_DIR`,
  `EMBEDDINGS_FAKE` comentado), `.gitignore` (`.data/`), `e2e/` (o ambiente de E2E sobe o worker
  com `EMBEDDINGS_FAKE=1` e uma pasta de arquivos temporária)
- Test: `packages/files/test/disk.test.ts`, `apps/worker/test/{index-source,index-entry,fetch-page}.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3; `loadMasterKeys`/`decryptSecret` (Plano 1) para ler a chave do provedor de
  embeddings; `createGuardedFetch({ allowPrivate: false })`.
- Produces:
  - Fila `knowledge` com jobs `index-source { workspaceId, sourceId }`,
    `index-entry { workspaceId, entryId }`, `reindex-workspace { workspaceId }`;
    `enqueueKnowledge(queue, job)`; 3 tentativas com espera exponencial a partir de 2 s; `jobId`
    determinístico por fonte/entrada para não duplicar jobs da mesma fonte na fila.
  - `interface FileStore { put(key: string, bytes: Uint8Array, mediaType: string): Promise<void>; get(key: string): Promise<Uint8Array>; delete(key: string): Promise<void> }`;
    `createDiskStore(dir: string): FileStore` (chave validada: só `[a-z0-9/-]`, sem `..`).
  - `fetchPage(url: string, fetchImpl): Promise<{ title: string | null; sections: Section[] }>` —
    até 5 MB lidos em streaming, tempo limite 15 s, `text/html` ou `text/plain`, erros
    `url_nao_permitida`, `pagina_grande_demais`, `tipo_nao_suportado`, `pagina_indisponivel`.
  - Processamento de `index-source`: status `processando` → arquivo do `FileStore` ou `fetchPage`
    → `extractText`/`htmlToSections` → `chunkSections` → embeddings → `replaceForSource` → status
    `pronto`, `chunk_count`, `indexed_at`. Qualquer `ExtractError`/`EmbeddingError`/erro de página
    → status `erro` com a mensagem pt-BR do código (tabela de mensagens em `apps/worker/src/messages.ts`).
    Fonte que não existe mais → termina sem erro. `index-entry` igual, com `entryToChunk`.
    `reindex-workspace` enfileira todas as fontes e entradas do workspace.

- [ ] **Step 1: Testes** (Postgres real, Valkey real, embedder `fake`, `FileStore` em pasta
  temporária) — PDF de 2 páginas → fonte `pronto` com `chunk_count > 0` e pedaços com `page`; PDF
  escaneado → `erro` com "Não achei texto neste arquivo (parece uma imagem escaneada)"; embedder
  que lança `indisponivel` → `erro` com "O serviço de embeddings não respondeu"; fonte apagada antes
  do job rodar → job termina sem erro e não sobra pedaço; reindexar uma fonte troca os pedaços
  antigos; `fetchPage` para `http://127.0.0.1:…` → `url_nao_permitida`; servidor de teste que manda
  6 MB → `pagina_grande_demais` sem ler tudo; `application/zip` → `tipo_nao_suportado`; entrada
  manual → exatamente um pedaço; chave do disco com `../` é recusada.
- [ ] **Step 2: Ver falhar.**
- [ ] **Step 3: Implementar.** O worker carrega env com Zod (`DATABASE_URL`, `VALKEY_URL`,
  `BOTBOT_MASTER_KEY`, `FILES_DIR`, `OLLAMA_URL`, `NODE_ENV`), limita concorrência a 2 jobs e
  encerra com `SIGTERM` esperando o job atual. Toda leitura e escrita via `scoped`.
- [ ] **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(worker): fila e indexação de fontes e perguntas do FAQ"`

---

### Task 5: Busca híbrida

**Files:**
- Create: `packages/knowledge/src/search.ts`
- Modify: `packages/db/src/scoped.ts` (repositório `knowledge.hybridSearch`)
- Test: `packages/db/test/hybrid-search.test.ts`, `packages/knowledge/test/search.test.ts`

**Interfaces:**
- Consumes: Tasks 1 e 3.
- Produces:
  - `scoped(db, ws).knowledge.hybridSearch({ faqIds: string[]; embedding: number[]; embeddingModel: string; text: string; limit: number }): Promise<SearchHit[]>`
    com `type SearchHit = { chunkId: string; faqId: string; text: string; title: string | null; page: number | null; sourceTitle: string | null; score: number }`.
    Considera só pedaços com `embedding_model = embeddingModel` na parte vetorial (os de modelo
    antigo ainda entram pela parte textual); traz 20 de cada lado, combina por RRF
    `score = Σ 1/(60 + posição)` e devolve os `limit` melhores. `faqIds` filtrado por `ownedIds`.
  - `searchKnowledge(deps: { db, workspaceId, embedder: Embedder }, input: { faqIds: string[]; query: string; limit?: number; minScore?: number }): Promise<SearchHit[]>`
    — padrão `limit: 6`, `minScore: 0.02`; `faqIds` vazio ou consulta vazia → `[]`.

- [ ] **Step 1: Testes** — com três pedaços ("horário de atendimento é das 8h às 18h", "aceitamos
  Pix e cartão", "entregamos em todo o Brasil"), a busca "que horas vocês abrem" traz o do horário
  primeiro; a busca textual exata "Pix" acha o de pagamento mesmo com embedding sem relação;
  pedaço de outro workspace nunca aparece, mesmo passando o `faqId` dele; pedaço com
  `embedding_model` antigo só aparece pela parte textual; resultados abaixo de `minScore` são
  cortados; `faqIds: []` → `[]` sem consultar o banco.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar** (uma consulta SQL com duas CTEs; conferir
  com `EXPLAIN` que o índice HNSW é usado e anotar no relatório). · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(knowledge): busca híbrida vetorial e textual com ranking recíproco"`

---

### Task 6: FAQ no turno do atendente

**Files:**
- Create: `packages/knowledge/src/turn-knowledge.ts`
- Modify: `packages/agent/src/turn/context.ts` (neutralizar `< /referencia` e variações com espaço
  e maiúsculas), `packages/agent/src/turn/types.ts` (campo `knowledge` no resultado),
  `apps/api/src/routes/playground.ts`
- Test: `packages/knowledge/test/turn-knowledge.test.ts`, `packages/agent/test/context.test.ts`,
  `apps/api/test/playground-faq.test.ts`

**Interfaces:**
- Consumes: `searchKnowledge` (Task 5), `createEmbedder` (Task 3), `runTurn`/`BotTool`/`TurnInput`
  (Plano 1).
- Produces:
  - `prepareKnowledge(deps: { db, workspaceId, embedder: Embedder | null }, input: { config: AttendantConfig; incoming: ChatMessage[] }): Promise<{ extraContext: string[]; tools: Record<string, BotTool>; hits: SearchHit[]; warning: string | null }>`
    — busca automática com o texto das mensagens novas juntas; cada trecho vira
    `"[<título da fonte>, p. <página>] <texto>"`; registra a ferramenta `buscar_faq({ consulta:
    string })` só quando `config.tools.builtin.searchFaq` é verdadeiro e `config.knowledge.faqIds`
    não está vazio; a ferramenta devolve até 6 trechos `{ trecho, fonte }`. Falha do embedder →
    `extraContext: []`, `warning: "busca no FAQ indisponível"`, a ferramenta devolve
    `{ erro: "busca indisponível" }`, e nada lança.
  - `TurnResult.knowledge?: { chunkId: string; sourceTitle: string | null; score: number }[]`
    (preenchido pela rota, não pelo `runTurn`).
  - SSE da janela de teste ganha o evento `knowledge` `{ hits: { sourceTitle, page, score, preview }[], warning }`
    enviado antes do `reply` (`preview` = primeiros 200 caracteres do trecho).

- [ ] **Step 1: Testes** — atendente com FAQ que tem "aceitamos Pix" e provedor `fake`: o
  `extraContext` passado ao turno contém o trecho e o evento `knowledge` lista a fonte; com
  `searchFaq: false` a ferramenta não é oferecida; `#ferramenta:buscar_faq` no `fake` gera um passo
  com a saída da busca; embedder que lança → a resposta sai normalmente, `warning` aparece no
  evento; trecho com `< /referencia>` e `</REFERENCIA >` aparece neutralizado no texto do sistema
  e o delimitador real aparece uma vez só; atendente sem FAQ não chama o embedder.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** A rota monta o embedder com
  `workspaces.embedding_provider_id`/`embedding_model` (colunas da Task 1; nulo = `ollama-local`
  com `bge-m3`), respeitando `EMBEDDINGS_FAKE`. · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(agent): trechos do FAQ e ferramenta buscar_faq no turno"`

---

### Task 7: API do FAQ e das configurações de embedding

**Files:**
- Create: `apps/api/src/routes/faqs.ts`, `apps/api/src/routes/knowledge-sources.ts`,
  `apps/api/src/routes/embedding.ts`, `apps/api/src/services/knowledge.ts`
- Modify: `apps/api/src/server.ts` (registrar rotas, `@fastify/multipart` só na rota de upload, fila
  e `FileStore` como dependências), `apps/api/src/plugins/session.ts` (a checagem de content-type
  aceita `multipart/form-data` só na rota de upload), `apps/api/src/services/attendants.ts`
  (recusar `faqIds` de fora)
- Test: `apps/api/test/{faqs,knowledge-sources,embedding}.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 3 e 4.
- Produces:
  - `GET /api/faqs?q=` → `{ id, name, entryCount, sourceCount, updatedAt }[]` · `POST /api/faqs { name }`
    · `GET /api/faqs/:id` · `PATCH /api/faqs/:id { name }` · `DELETE /api/faqs/:id`
  - `GET /api/faqs/:id/entries` · `POST /api/faqs/:id/entries { question, variations, answer }` ·
    `PATCH /api/faqs/:id/entries/:entryId` · `DELETE …/:entryId` — criar ou editar enfileira
    `index-entry`.
  - `GET /api/faqs/:id/sources` → `{ id, kind, title, url, mediaType, sizeBytes, status, error, chunkCount, indexedAt }[]`
    · `POST /api/faqs/:id/sources/upload` (multipart, campo `file`, ≤ 20 MB, tipos da Global
    Constraints; 413 `arquivo_grande_demais`, 415 `tipo_nao_suportado`) · `POST /api/faqs/:id/sources/url { url }`
    (valida `http(s)` e o guard estrito antes de enfileirar; 400 `url_nao_permitida`) ·
    `POST …/sources/:sourceId/refresh` · `DELETE …/sources/:sourceId` (apaga também o arquivo do
    `FileStore`).
  - `GET /api/workspace/embedding` → `{ target: "ollama-local" | providerId, model, status: { total, pronto, erro, pendente } }`
    · `PUT /api/workspace/embedding { providerId: string | null, model }` → testa o embedder com uma
    frase (400 com o código do `EmbeddingError` se falhar) e, se o alvo ou o modelo mudou, enfileira
    `reindex-workspace`.
  - `PUT /api/attendants/:id` recusa com 400 `faq_invalido` quando algum `config.knowledge.faqIds`
    não é do workspace.
  - Toda rota: id de outro workspace ou não UUID → 404 antes de qualquer trabalho.

- [ ] **Step 1: Testes** — CRUD de FAQ e entradas com isolamento (404 do outro workspace); criar
  entrada enfileira `index-entry` (fila de teste inspecionada); upload de PDF → 201, arquivo no
  `FileStore`, job `index-source`; upload de 21 MB → 413 sem gravar nada; upload `.zip` → 415;
  URL `http://10.0.0.1/` → 400 `url_nao_permitida`; apagar fonte apaga o arquivo; `PUT` de embedding
  com embedder `fake` muda o modelo e enfileira `reindex-workspace`; com embedder que falha → 400
  `indisponivel` e nada muda; `PUT` do atendente com `faqIds` de outro workspace → 400
  `faq_invalido`; upload sem `Origin` válido continua barrado pela checagem de origem.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(api): FAQs, fontes, upload e configuração de embeddings"`

---

### Task 8: Painel — telas do FAQ

**Files:**
- Create: `apps/web/src/app/(app)/faq/page.tsx`, `apps/web/src/app/(app)/faq/[id]/page.tsx`,
  `apps/web/src/components/faq/{entries-tab,sources-tab,source-status,upload-dropzone,autolearn-tab}.tsx`
- Modify: `apps/web/src/components/nav-items.ts` (FAQ deixa de ser "Disponível em breve")
- Test: `e2e/tests/faq.spec.ts`

**Interfaces:**
- Consumes: rotas da Task 7.
- Produces: lista de FAQs (busca por nome, estado vazio "Criar primeiro FAQ", diálogo de nome);
  página do FAQ com abas **Perguntas e respostas**, **Fontes** e **AutoLearn** (desabilitada, "Em
  breve"); perguntas com variações em lista editável; fontes com upload por arrastar ou escolher,
  campo de URL, selo de status (Na fila, Processando, Pronto, Erro com o motivo) atualizado por
  consulta a cada 3 s enquanto houver fonte pendente, ações Atualizar e Excluir com confirmação.

- [ ] **Step 1: Teste E2E** (worker e embedder `fake` no ambiente de E2E) — criar FAQ "Loja" →
  aparece na lista; adicionar a pergunta "Vocês aceitam Pix?" com a variação "pode pagar com pix" e
  a resposta "Sim, aceitamos Pix." → aparece na aba; enviar um TXT → o selo passa de "Na fila" a
  "Pronto"; enviar um PDF só com imagem → "Erro" com o motivo legível; aba AutoLearn desabilitada;
  buscar "loj" filtra a lista.
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar** no padrão visual das telas do Plano 1. ·
  **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(web): telas do FAQ com perguntas, fontes e status"`

---

### Task 9: Painel — conhecimento do atendente, trechos no teste e embeddings

**Files:**
- Modify: `apps/web/src/components/attendant-editor/knowledge-section.tsx` (escolher FAQs),
  `apps/web/src/components/playground/steps-panel.tsx` (trechos usados),
  `apps/web/src/lib/sse.ts`/`playground.ts` (evento `knowledge`)
- Create: `apps/web/src/app/(app)/configuracoes/embeddings/page.tsx`
- Test: `e2e/tests/faq-in-attendant.spec.ts`

**Interfaces:**
- Consumes: Tasks 6 e 7; editor e janela de teste do Plano 1.
- Produces: seção **Conhecimento** do editor com lista de FAQs para marcar (nome, quantidade de
  perguntas e fontes, aviso quando algum tem fonte com erro) e link "Gerenciar FAQs"; painel de
  passos da janela de teste com o bloco **Trechos do FAQ** por turno (fonte, página, prévia,
  pontuação) e o aviso "busca no FAQ indisponível" quando vier; página **Configurações →
  Embeddings** com Ollama local (padrão) ou um provedor cadastrado, campo de modelo, botão Salvar
  que testa antes, e o progresso da reindexação (pronto/pendente/erro).

- [ ] **Step 1: Teste E2E** — ligar o FAQ "Loja" à atendente pela seção Conhecimento e salvar; na
  janela de teste mandar "aceita pix?" → a resposta sai e o painel mostra o trecho "Sim, aceitamos
  Pix." como usado; trocar o modelo de embeddings para outro do `fake` → a página mostra a
  reindexação até tudo "Pronto".
- [ ] **Step 2: Ver falhar.** · **Step 3: Implementar.** · **Step 4: Ver passar.**
- [ ] **Step 5: Commit** · `git commit -m "feat(web): FAQ no atendente, trechos na janela de teste e embeddings"`
