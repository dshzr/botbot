<p align="center">
  <img src=".github/botbot.svg" alt="Botbot" width="96" height="96">
</p>

<h1 align="center">Botbot</h1>

<p align="center">
  Atendentes de IA de código aberto para WhatsApp, site e equipe, no seu servidor.<br>
  <a href="https://botbot.wellingtonsantiago.com.br">Site</a> ·
  <a href="https://github.com/dshzr/botbot/issues/new?template=problema.yml">Reportar um problema</a> ·
  <a href="https://github.com/dshzr/botbot/issues/new?template=ideia.yml">Sugerir uma ideia</a>
</p>

Plataforma de atendentes de IA para atendimento ao cliente. Monorepo pnpm + Turborepo.

## Requisitos

Node 22.19 ou mais novo (`.nvmrc`; o `undici` 8 exige >=22.19), pnpm 11, Docker.

## Começando

```bash
pnpm install
cp .env.example .env   # preencher BOTBOT_MASTER_KEY e BETTER_AUTH_SECRET
pnpm db:up             # Postgres 17 (pgvector), Valkey e Ollama (bge-m3)
pnpm db:migrate        # cria as tabelas (a API não roda migrations ao subir)
pnpm dev               # painel em http://localhost:3000, API em :3001 e o worker de indexação
```

Na primeira vez, o serviço `ollama-pull` baixa o modelo de embeddings `bge-m3` (cerca de 1,2 GB;
leva alguns minutos conforme a conexão). Os embeddings do FAQ só funcionam depois que ele termina
(`docker compose -f docker/compose.dev.yml logs ollama-pull`).

Se uma fonte do FAQ fica parada em "Na fila", o worker de indexação ou o Valkey está fora do ar:
confira se o `pnpm dev` está rodando (o worker sobe junto) e se `pnpm db:up` terminou; depois use
"atualizar" na fonte ou "Tentar de novo" em Configurações > Embeddings.

A primeira tela é `/configurar`: cria o dono e o workspace (só funciona uma vez). Se
`SETUP_TOKEN` estiver definido no `.env`, a tela pede esse token (obrigatório em produção;
opcional em dev). Depois disso o login fica em `/entrar`.

Se as portas 5432/6379 já estiverem em uso, ajuste `POSTGRES_PORT` e `VALKEY_PORT` no `.env`
(e as portas em `DATABASE_URL`/`VALKEY_URL`). Os serviços só escutam em 127.0.0.1.

## Scripts

- `pnpm dev`: desenvolvimento (apps)
- `pnpm test`: Vitest
- `pnpm lint`: Biome
- `pnpm typecheck`: TypeScript (via Turborepo)
- `pnpm db:up` / `pnpm db:down`: serviços de desenvolvimento
- `pnpm db:migrate`: aplica as migrações em `DATABASE_URL`
- `pnpm e2e`: Playwright (banco próprio `botbot_e2e`)

## Licença

Código aberto sob a [GNU AGPL-3.0](LICENSE). Você pode usar, estudar, mudar e distribuir o Botbot. Se oferecer uma versão modificada como serviço para outras pessoas, precisa disponibilizar o código dessa versão sob a mesma licença.

Feito por [Wellington Santiago](https://www.linkedin.com/in/wellington-santiago-dev/) · [wellingtonsantiago.com.br](https://wellingtonsantiago.com.br).
