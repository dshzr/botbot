# Botbot — módulo Atendentes (design)

Data: 14/12/2026 · Autor: Wellington (decisões) + Claude (redação e escolhas marcadas como "escolha do Claude")

## 1. Intenção

O Wellington quer uma plataforma própria de **atendentes de IA**: bots que conversam com clientes e
leads no WhatsApp e no site, consultam um FAQ, usam ferramentas de outros sistemas e passam a
conversa para um humano quando precisa. A referência funcional é o módulo "Atendentes" do SquadOS
(Atendentes IA, FAQ de Atendimento, Modelos, Caixas de Entrada, Conectores), mas o produto é nosso,
com visual próprio e sem copiar marca, ilustrações ou textos de lá.

No começo, quem usa é só o Wellington. Mesmo assim, ele quer o produto "perfeito": qualidade de
produção, sem gambiarra e sem tela pela metade. Por isso a primeira versão faz **poucas coisas
completas** em vez de copiar todas as telas da referência.

O projeto é novo, em `~/Documents/botbot`. Não reaproveita código do Compartilha Hub e não é da Voltz.

## 2. Objetivos, não-objetivos e anti-objetivos

### Objetivos da primeira versão
- Criar e editar atendentes (prompt, modelo, ferramentas, conhecimento, canais, multimodal,
  segurança) e testá-los numa janela de conversa dentro do painel.
- Conectar um número de WhatsApp por QR code e ter o atendente respondendo nele de forma estável.
- Ter o atendente no site por widget e por uma página pública de chat.
- Escolher qualquer modelo: OpenRouter, chaves diretas (Anthropic, OpenAI, Google), endpoint
  compatível com OpenAI, e **as assinaturas do Claude e do ChatGPT** (como o OpenBot faz).
- FAQ com perguntas e respostas manuais e documentos (PDF, DOCX, TXT, páginas web).
- Conectores: ferramentas HTTP configuráveis e servidores MCP remotos.
- Uma tela de conversas onde o Wellington acompanha tudo, assume uma conversa e devolve ao bot.
- Respostas rápidas para o humano usar nas conversas.

### Não-objetivos (ficam para depois)
- Outros canais: WhatsApp oficial (Cloud API), Z-API, UAZAPI, Evolution, Instagram Direct e
  comentários, e-mail, Telegram, API REST pública de canal.
- Templates de WhatsApp (só existem na API oficial).
- AutoLearn (aprender FAQ a partir das conversas).
- Catálogo de conectores prontos (os 90 da referência). Via MCP, boa parte já funciona.
- CRM completo (responsáveis, adiadas, várias pessoas na equipe), Campanhas, Cérebro.
- Cadastro público, convite de equipe, planos, cobrança e créditos.
- MCP com OAuth e MCP local por stdio.
- Envio de áudio gerado por voz.

### Anti-objetivos (falhas mesmo que "funcione")
- O bot **inventar** resposta que não está no FAQ, no prompt ou numa ferramenta.
- O bot responder **depois que um humano assumiu** a conversa.
- **Respostas duplicadas** ou fora de ordem (mensagem repetida da rede, duas respostas para o mesmo
  bloco de mensagens).
- Uma mensagem de cliente conseguir **executar comando, ler arquivo ou navegar** no servidor.
- Perder a sessão do WhatsApp **sem aviso** no painel.
- O número ser banido por comportamento de robô que dava para evitar (rajada de envios, intervalo fixo).
- Dados de uma conta (workspace) aparecerem em outra.
- Segredos (chaves, tokens, sessão do WhatsApp) gravados em texto puro.

### Como saber que deu certo
O Wellington conecta o número dele por QR, cria um atendente usando a assinatura do Claude e um FAQ,
manda mensagens de outro celular e recebe respostas corretas, no tom configurado, uma por bloco de
mensagens. Ele vê a conversa em tempo real no painel, assume, responde com uma resposta rápida e
devolve ao bot. Reiniciar a API não derruba o WhatsApp nem perde mensagem.

## 3. Restrições

- **Backend 100% próprio em TypeScript.** Sem n8n, sem Evolution API, sem plataforma de agentes de
  terceiros.
- **WhatsApp pelo Baileys direto** (pacote npm `baileys`, oficial do WhiskeySockets; 7.2.2 e MIT em
  14/12/2026). Versão fixada; nunca forks. Já houve fork malicioso no npm (`lotusbail`).
- **UI com shadcn/ui.**
- **Assinatura do Claude em todos os atendentes, com risco aceito.** A página de legal da Anthropic
  diz que produtos de terceiros devem usar chave de API e que os limites dos planos supõem uso
  individual. O OpenBot classifica como "risco alto" outras pessoas usando o plano de uma pessoa.
  O Wellington decidiu liberar mesmo assim (14/12/2026). A tela de modelos mostra esse aviso.
- **Nada de código do OpenBot.** Ele é licenciado sob PolyForm Noncommercial: serve de referência de
  como fazer, não de fonte para copiar.
- Banco preparado para mais de um workspace desde o início (todo dado com `workspace_id`), mesmo com
  um usuário só.

## 4. Abordagens consideradas

| | Abordagem | Ganho | Custo |
|---|---|---|---|
| **A (escolhida)** | Serviços separados num monorepo: `api`, `worker`, `whatsapp`, `web` | Deploy da API não derruba WhatsApp nem corta resposta; processos pesados do `claude` isolados no worker | Quatro processos (um `docker compose up`) |
| B | Next.js como backend + um worker | Menos peças | Backend misturado com a UI; widget, página pública e API presos ao Next |
| C | Um processo só | Deploy mais simples | Cada reinício derruba as sessões do WhatsApp e mata respostas em andamento |

O Wellington escolheu **A** em 14/12/2026.

## 5. Decisões já tomadas

### Stack
- **Node 22 LTS** (instalado; o piso do AI SDK 7), TypeScript estrito, **pnpm workspaces + Turborepo** (escolha do Claude).
- **API:** Fastify, validação com Zod, logs com pino.
- **Banco:** **Postgres puro com pgvector**, via Drizzle (migrations versionadas). Não usa Supabase
  (escolha do Claude, confirmada implicitamente pela abordagem; trocar só se o Wellington pedir).
- **Login:** Better Auth (e-mail e senha), com o dono do workspace como único usuário na v1.
- **Filas e travas:** BullMQ sobre Valkey. Pub/sub do Valkey para levar eventos ao painel.
- **Tempo real no painel:** WebSocket do próprio Fastify.
- **Arquivos** (mídias, PDFs, avatares): armazenamento compatível com S3; MinIO no Docker
  (escolha do Claude).
- **Painel:** Next.js (App Router) + shadcn/ui + Tailwind, falando só com a `api` (nada de acesso
  direto ao banco pelo Next).
- **Visual estilo Apple** (pedido do Wellington em 14/12/2026): o design system "iOS 27 / Liquid
  Glass" que ele já usa, descrito na nota
  `~/Documents/wellingtonvault/Geral/Design system iOS 27 (Liquid Glass) para web.md` — fundo cinza
  agrupado, superfícies brancas, vidro só no que flutua (barra lateral, diálogos, toasts), azul do
  sistema como único acento, cantos grandes sem bordas, fonte do sistema (SF Pro), títulos grandes,
  modo escuro com as cores oficiais e seletor Automático/Claro/Escuro sem piscar. Os primitivos do
  shadcn são reestilizados conforme a nota.
- **IA:** AI SDK 7 para provedores por chave; Claude Agent SDK para a assinatura do Claude; `codex
  app-server` para a assinatura do ChatGPT.
- **Transcrição de áudio:** contêiner local de Whisper compatível com a API da OpenAI (por exemplo,
  speaches com faster-whisper), trocável por um provedor externo (escolha do Claude).
- **Testes:** Vitest (unidade e integração com Postgres e Valkey reais em contêiner) e Playwright
  (painel e widget).
- **Execução:** Docker Compose com `postgres`, `valkey`, `minio`, `whisper`, `ollama`, `api`,
  `worker`, `whatsapp`, `web`.
- **Onde roda (escolha do Claude, o Wellington delegou):** desenvolvimento no Mac com o mesmo
  Compose; produção numa **VPS Linux via Easypanel**, que o Wellington já usa, com domínio próprio e
  HTTPS feitos pelo Easypanel (sem proxy reverso no Compose). Backups diários do Postgres e do
  MinIO. Tamanho inicial sugerido: 4 vCPU e 8 GB de RAM (Whisper, Ollama e os processos `claude`/
  `codex`); o worker limita turnos simultâneos para caber nisso. Na VPS o login da assinatura usa o
  fluxo de colar código descrito na seção 8.

### Estrutura do monorepo (escolha do Claude)
```
apps/
  api/        Fastify: rotas do painel, widget, página pública, WebSocket, webhooks internos
  worker/     consumidores BullMQ: rodar atendente, enviar resposta, indexar FAQ, transcrever
  whatsapp/   gerente de sessões Baileys (conecta, reconecta, recebe, envia)
  web/        painel Next.js + shadcn
  widget/     script do widget (bundle pequeno, sem React) e a página pública
packages/
  db/         esquema Drizzle, migrations, consultas comuns
  core/       tipos de domínio, regras (horário, passagem para humano), criptografia
  agent/      montagem do contexto, ferramentas, adaptadores de modelo
  channels/   interface de canal e implementações (baileys, widget, pagina-publica)
  queue/      nomes de fila, payloads tipados (Zod), helpers de trava
```

## 6. O que entra em cada tela (v1)

Navegação lateral do módulo: **Atendentes IA, FAQ de Atendimento, Modelos, Caixas de Entrada,
Conectores**, mais **Conversas** (a tela do humano) e **Configurações** (provedores de IA, conta).

> Nota de nomes: na referência, "Modelos" significa **respostas rápidas** (e templates de WhatsApp),
> não modelos de IA. Mantemos isso. Provedores e chaves de IA ficam em **Configurações → Provedores
> de IA**, e a escolha do modelo fica no editor de cada atendente.

### 6.1 Atendentes IA
- **Lista:** busca, alternar lista/grade, "Novo atendente". Colunas: avatar, nome, status
  (ativo/pausado), última mensagem, ações (conversar, editar, excluir). Seleção em lote para
  pausar/excluir.
- **Editor** com seções:
  - **Prompt:** nome, avatar, instruções (texto longo), tom, idioma, mensagem de boas-vindas
    opcional, mensagem para quando não souber responder.
  - **Ferramentas:** quais ferramentas o atendente pode usar (conectores HTTP e MCP do workspace,
    mais as nativas do Botbot: buscar no FAQ, passar para humano, encerrar conversa).
  - **Conhecimento:** quais FAQs e documentos ele consulta.
  - **Caixas de entrada:** em quais canais ele responde.
  - **Modelo:** provedor, modelo, nível de raciocínio (quando o modelo aceita), limite de tamanho da
    resposta, modelo de reserva opcional se o principal falhar.
  - **Multimodal:** aceitar imagens (manda ao modelo se ele enxerga), transcrever áudios, o que
    fazer com documentos recebidos.
  - **Segurança:** limite de mensagens por contato por hora; quando passar para humano (pedido
    explícito, palavras-chave, N respostas "não sei", falha de ferramenta); assuntos proibidos.
    O horário de atendimento **não** fica no atendente: fica na caixa de entrada (6.4), para não
    haver dois horários brigando (escolha do Claude).
  - **Acesso:** na v1, só exibe o dono; o campo existe para a equipe no futuro.
- **Versões:** cada vez que o atendente é salvo, grava uma versão. Cada resposta registra a versão
  usada. Dá para ver versões anteriores e restaurar.
- **Janela de teste:** chat dentro do painel com o atendente, seletor de modelo para testar outro sem
  salvar, anexar imagem e gravar áudio, e um painel lateral mostrando o que o atendente fez
  (trechos do FAQ usados, ferramentas chamadas com entrada e saída, tokens e tempo).

### 6.2 FAQ de Atendimento
- Um workspace tem vários **FAQs** (coleções com nome). Cada FAQ tem:
  - **Perguntas e respostas** escritas à mão (pergunta, variações da pergunta, resposta).
  - **Fontes:** upload de PDF, DOCX, TXT, MD; ou URL de página web (baixa uma vez e permite
    "atualizar"). Mostra status de indexação (na fila, processando, pronto, erro com motivo).
- Busca na lista por nome; estado vazio com "Criar primeiro FAQ".
- Aba **AutoLearn** aparece desabilitada com "em breve" (não-objetivo da v1).

### 6.3 Modelos (respostas rápidas)
- Lista de respostas rápidas: atalho, título, texto com variáveis `{{nome}}` (primeiro nome do
  contato) e `{{nome_completo}}`.
- Usadas na tela de Conversas digitando `/` no campo de resposta.
- Aba "Templates de WhatsApp" aparece desabilitada com "disponível com o WhatsApp oficial".

### 6.4 Caixas de entrada
- Lista com busca, filtros por **canal**, **destino** (atendente ou humano) e **modo**; abas **Em
  uso** e **Encerradas**.
- **Modo** (escolha do Claude, a referência não explica): `bot` (o atendente responde sempre),
  `bot fora do horário` (humano no horário, bot fora), `humano` (só humano; o bot não responde).
- **Horário de atendimento** é da caixa (dias da semana e faixas de hora no fuso do workspace),
  junto com a mensagem para fora do horário. É o único horário do sistema (escolha do Claude).
- **Conectar caixa de entrada** abre a escolha de canal. Na v1 ficam ativos:
  - **WhatsApp QR Code** (Baileys): mostra QR, alternativa por código de pareamento, status ao vivo
    (aguardando leitura, conectado, reconectando, desconectado, banido/expulso), número e nome.
    Limite configurável de envios por hora (padrão 200, como na referência).
  - **Widget:** cor, posição, mensagem inicial, domínios permitidos; gera o trecho de código.
  - **Página pública:** endereço próprio (`/c/<slug>`), título e descrição.
  - Os outros canais aparecem desabilitados com "em breve".
- **Número do WhatsApp (escolha do Claude, o Wellington delegou):** o caminho recomendado é um
  número só do bot, e o padrão da caixa é responder a todos. Para quem conectar um número pessoal,
  a caixa tem o filtro **Quem o bot atende**: `todos` (padrão), `só quem não está nos meus contatos`
  (usa a agenda sincronizada pelo Baileys) ou `só uma lista de números`; mais uma lista de bloqueados
  que vale em qualquer opção. A tela de conexão avisa que número pessoal mistura família e amigos.
- Cada caixa aponta para um atendente (ou nenhum, se o modo for `humano`).
- "Encerrar" uma caixa desconecta e arquiva (WhatsApp faz logout e apaga a sessão salva).

### 6.5 Conectores
- Lista de conectores do workspace e botão **Nova ferramenta**:
  - **Ferramenta HTTP:** nome e descrição (o que o modelo lê), método, URL com variáveis,
    cabeçalhos (valores secretos guardados criptografados), corpo modelo, parâmetros em JSON Schema,
    tempo limite, e um botão "testar" com valores de exemplo.
  - **Servidor MCP remoto** (HTTP "streamable" ou SSE): URL, cabeçalho de autenticação opcional;
    ao salvar, lista as ferramentas do servidor e deixa escolher quais ficam disponíveis.
- Catálogo pronto fica para depois (não-objetivo).

### 6.6 Conversas (o "CRM mínimo")
- Lista à esquerda com filtros: **Para responder** (está com humano e a última mensagem é do
  contato), **Com o bot**, **Todas**, **Encerradas**; busca por nome, número ou texto.
- Conversa à direita: mensagens com mídia, quem respondeu (bot, humano), passos do bot recolhidos
  (ferramentas usadas), botões **Assumir**, **Devolver ao bot**, **Encerrar**.
- Campo de resposta com respostas rápidas (`/`), anexo e emoji. Ao digitar, a conversa passa para
  humano automaticamente.
- Ficha do contato: nome, número, canal, primeira e última interação, notas livres.
- Tudo em tempo real.

### 6.7 Configurações
- **Provedores de IA:** ver seção 8.
- **Conta:** nome do workspace, fuso horário (padrão `America/Sao_Paulo`), senha.

## 7. Como uma mensagem é tratada

```
canal (Baileys / widget / página) ──► grava mensagem (idempotente) ──► fila "inbound"
        ▲                                                                   │
        │                                                     espera de agrupamento
        │                                                     (padrão 4 s, por atendente)
        │                                                                   ▼
  serviço whatsapp ◄── fila "outbound" ◄── worker roda o atendente (trava por conversa)
```

Regras:
1. **Idempotência:** cada mensagem recebida tem chave única `(caixa, id_externo)`. Duplicata é
   descartada sem erro.
2. **Agrupamento:** cada mensagem nova empurra para frente um job atrasado por conversa (id do job =
   id da conversa). Quando o contato para de escrever pela janela configurada, o worker processa o
   bloco inteiro.
3. **Trava por conversa:** só um turno de atendente por conversa ao mesmo tempo (trava no Valkey com
   prazo e renovação). Se chegar mensagem nova durante um turno, ela gera um novo turno depois.
4. **Antes de responder** o worker confere de novo: a conversa ainda está com o bot? A caixa ainda
   está em modo bot? Está no horário? O contato passou do limite por hora? Qualquer "não" cancela o
   envio e registra o motivo.
5. **Contexto do modelo:** prompt do atendente + regras fixas do Botbot (não inventar, usar
   ferramentas, como passar para humano) + trechos do FAQ mais relevantes para o bloco (busca
   automática a cada turno) + histórico recente da conversa (limite por tokens) + mensagens novas.
   Nosso banco é a fonte da verdade do histórico; nenhum provedor guarda estado entre turnos
   (escolha do Claude: deixa todos os provedores iguais e sobrevive a reinícios).
6. **Ferramentas nativas:** `buscar_faq` (para buscas além do que veio automático),
   `passar_para_humano` (com motivo), `encerrar_conversa`. Mais as ferramentas dos conectores
   habilitados.
7. **Envio no WhatsApp:** marca como lida, mostra "digitando" por um tempo proporcional ao tamanho do
   texto com variação aleatória, divide respostas longas em mensagens menores em pontos naturais,
   respeita o limite por hora da caixa com fila, e nunca usa intervalo fixo.
8. **Falhas:** erro do modelo tenta de novo com espera crescente e depois o modelo de reserva; se
   tudo falhar, manda a mensagem de "não sei / vou chamar alguém" e passa para humano. Erro de envio
   fica visível na conversa com "tentar de novo".
9. **Passagem para humano:** muda a conversa para `humano`, avisa o contato (texto configurável) e
   aparece em "Para responder" no painel, com notificação no navegador.
10. **Resposta pelo próprio celular:** o Botbot guarda o id de cada mensagem que ele mesmo envia.
    Uma mensagem `fromMe` que não está nessa lista foi escrita pelo dono no celular ou no WhatsApp
    Web: ela é gravada como resposta humana e **passa a conversa para `humano`** na hora, cancelando
    qualquer turno do bot pendente (escolha do Claude, decorre do anti-objetivo).
11. **O que o canal WhatsApp ignora sempre:** grupos, status, listas de transmissão, canais,
    mensagens de sistema e reações. O histórico que o Baileys sincroniza ao conectar **não** é
    importado nem respondido. Mensagens que chegaram com o serviço fora do ar só são respondidas se
    tiverem até 15 minutos (configurável por caixa); as mais antigas aparecem no painel como "Para
    responder" (escolha do Claude).

### Ciclo de vida da conversa (escolha do Claude)
- Estados: `bot` → `humano` → `bot` (botão "Devolver ao bot" ou volta automática opcional depois de
  N horas sem resposta humana; desligada por padrão) → `encerrada`.
- Encerrar (pelo humano ou pela ferramenta `encerrar_conversa`) manda a mensagem de despedida se o
  atendente tiver uma configurada.
- Um contato com conversa encerrada que escreve de novo abre **uma conversa nova**, que começa
  conforme o modo da caixa naquele momento. O histórico das anteriores continua visível na ficha do
  contato e entra no contexto do bot só como resumo curto da última conversa.

## 8. Provedores de modelo

Uma interface única no pacote `agent` recebe o contexto montado e as ferramentas e devolve texto,
chamadas de ferramenta e uso de tokens. Implementações:

| Provedor | Como | Lista de modelos |
|---|---|---|
| OpenRouter | AI SDK (provedor OpenRouter), uma chave | API `/models` do OpenRouter, guardada em cache e atualizada uma vez por dia |
| Anthropic, OpenAI, Google (chave) | AI SDK, provedor de cada um | API de modelos de cada um |
| Compatível com OpenAI | AI SDK (`openai-compatible`), URL + chave opcional | `/models` do endpoint; se não existir, digitado |
| **Assinatura Claude** | Claude Agent SDK, que roda o binário oficial `claude` sem modificação | Modelos que o SDK informa como suportados |
| **Assinatura ChatGPT** | `codex app-server` (protocolo JSON-RPC por stdio) | Modelos que o app-server informa |

### Assinatura do Claude (detalhes obrigatórios)
- Login pelo próprio CLI: `claude auth login --claudeai`, disparado pelo painel. O painel mostra o
  link da Anthropic e, quando o servidor não tem navegador, um campo para colar o código que a página
  da Anthropic mostra. O Botbot **nunca lê, copia ou guarda** a credencial; ele só consulta
  `claude auth status`.
- O binário `claude` vem do pacote npm da Anthropic para a plataforma, com hash conferido e
  atualizador automático desligado só nessa cópia; atualização feita pelo painel.
- Cada turno roda **sem** as ferramentas nativas do Claude Code (nada de terminal, arquivos, busca
  web, subagentes), **sem** carregar configurações do usuário (`~/.claude`, CLAUDE.md, memórias,
  plugins), numa pasta de trabalho vazia e descartável, com as ferramentas do Botbot expostas como
  servidor MCP dentro do processo. Qualquer pedido de permissão é negado.
- Se houver `ANTHROPIC_API_KEY` no ambiente, o CLI a usa no lugar da assinatura; o Botbot remove essa
  variável do ambiente do processo quando o provedor escolhido for "Assinatura".
- Uso é contado em tokens; custo em dinheiro aparece como "assinatura".
- A tela mostra o aviso de risco (seção 3) uma vez, com confirmação.

### Assinatura do ChatGPT
- Login com `codex login` (conta ChatGPT) disparado pelo painel; o Botbot não guarda a credencial.
- Turnos com sandbox somente leitura numa pasta vazia, aprovações sempre negadas, sem comandos de
  shell, ferramentas do Botbot via MCP.
- O protocolo do app-server deve ser gerado a partir do próprio binário (comando de geração de
  esquema do Codex), não adivinhado.

### Chaves
- Guardadas criptografadas (AES-256-GCM, chave mestra em variável de ambiente, rotação possível).
- Botão "testar conexão" em cada provedor.

### Embeddings (FAQ)
- Provedor de embeddings configurável (OpenAI, Google, OpenRouter ou endpoint compatível, inclusive
  Ollama local). Dimensão gravada junto com o nome do modelo; trocar o modelo reindexa tudo
  (escolha do Claude).
- **Padrão sem chave nenhuma:** o Docker Compose traz um contêiner Ollama com um modelo de
  embeddings multilíngue (por exemplo `bge-m3`), já configurado. Assim o cenário de sucesso
  (assinatura do Claude + FAQ) funciona sem chave de API (escolha do Claude).

## 9. FAQ: indexação e busca

- Extração: PDF, DOCX, TXT, MD e HTML convertidos para texto limpo, com página/título guardados.
- Pedaços de ~800 tokens com sobreposição de ~100, respeitando títulos e parágrafos.
- Perguntas e respostas manuais viram um pedaço cada (pergunta + variações + resposta).
- Busca híbrida: similaridade vetorial (pgvector, índice HNSW) + busca textual do Postgres em
  português, combinadas por ranking recíproco; corte por pontuação mínima para não trazer lixo.
- Reindexação incremental por fonte; status visível na tela.

## 10. Dados (principais tabelas)

Todas com `id` (UUID v7), `workspace_id`, `created_at`, `updated_at`; isolamento garantido na camada
de consultas (todo acesso passa por funções que exigem o workspace) e por testes que provam que um
workspace não vê o outro.

- `workspaces`, `users`, `memberships` (+ tabelas do Better Auth)
- `ai_providers` (tipo, nome, segredo criptografado, status), `ai_models_cache`
- `attendants`, `attendant_versions` (config completa em JSON validado por Zod)
- `faqs`, `faq_entries`, `knowledge_sources`, `knowledge_chunks` (texto, `embedding vector`, `tsv`)
- `attendant_faqs`, `attendant_tools` (ligações)
- `connectors` (tipo http/mcp, config, segredos criptografados), `connector_tools`
- `inboxes` (canal, modo, atendente, config, status), `whatsapp_auth` (estado de autenticação do
  Baileys por caixa, criptografado, inclusive mapeamento LID ↔ número)
- `contacts` (por caixa: id externo, LID, número, nome), `conversations` (estado `bot`/`humano`/
  `encerrada`, última atividade)
- `messages` (direção, autor bot/humano/contato, tipo, texto, mídia, id externo, status de envio)
- `agent_runs` (conversa, versão do atendente, provedor, modelo, tokens, custo, tempo, erro),
  `tool_calls` (entrada, saída, duração, erro)
- `quick_replies`
- `media_objects` (chave no S3, tipo, tamanho)

## 11. Segurança

- Tudo que vem do contato é **dado não confiável**: vai para o modelo marcado como mensagem do
  usuário, nunca como instrução de sistema.
- Atendentes não têm ferramenta de shell, arquivo ou navegação em nenhum provedor.
- Ferramentas HTTP só chamam domínios que o Wellington cadastrou; bloqueio de IPs internos e
  `localhost` (contra SSRF), tempo limite e tamanho máximo de resposta.
- Segredos criptografados no banco; nunca aparecem em logs (pino com redação de campos).
- Widget e página pública: limite de mensagens por visitante e por IP, domínios permitidos, e
  proteção básica contra robôs.
- Sessão do WhatsApp criptografada; logout apaga a sessão de fato (o Baileys não limpa sozinho).
- Painel atrás de login; cookies seguros; CSRF nas rotas que mudam estado.

## 12. O que fica para o construtor

- Bibliotecas específicas de extração de PDF/DOCX, de divisão de texto e de componentes extras do
  shadcn.
- Formato exato das rotas da API e dos eventos de WebSocket.
- Valores padrão finos (janela de agrupamento, limites de histórico, tamanho dos pedaços), desde que
  configuráveis onde a seção 6 diz.
- Visual do painel dentro do shadcn: o Wellington não pediu um estilo específico além de "parecido
  em organização com a referência, com identidade própria"; modo claro e escuro.
- Ordem de implementação, desde que a janela de teste com um provedor por chave funcione antes do
  WhatsApp.

## 13. Riscos conhecidos

- **Conta do Claude ou do ChatGPT bloqueada** por uso da assinatura fora do uso individual. Aceito
  pelo Wellington. Mitigação: trocar o modelo do atendente para OpenRouter ou chave em um clique, e
  modelo de reserva por atendente.
- **Banimento do número** pelo uso do Baileys. Mitigação: comportamento humano no envio, limite por
  hora, só responder quem escreveu, número dedicado recomendado.
- **Quebra do Baileys** quando o WhatsApp muda. Mitigação: versão fixada, canal atrás de interface,
  alerta no painel quando a sessão cai.
- **Peso dos processos `claude` e `codex`** por turno. Mitigação: limite de turnos simultâneos no
  worker e fila.
