# Botbot

Plataforma de atendentes de IA para atendimento ao cliente. Monorepo pnpm + Turborepo.

## Requisitos

Node 22 (`.nvmrc`), pnpm 11, Docker.

## Começando

```bash
pnpm install
cp .env.example .env   # preencher BOTBOT_MASTER_KEY e BETTER_AUTH_SECRET
pnpm db:up             # Postgres 17 (pgvector) e Valkey
```

Se as portas 5432/6379 já estiverem em uso, ajuste `POSTGRES_PORT` e `VALKEY_PORT` no `.env`
(e as portas em `DATABASE_URL`/`VALKEY_URL`). Os serviços só escutam em 127.0.0.1.

## Scripts

- `pnpm dev`: desenvolvimento (apps)
- `pnpm test`: Vitest
- `pnpm lint`: Biome
- `pnpm typecheck`: TypeScript (via Turborepo)
- `pnpm db:up` / `pnpm db:down`: serviços de desenvolvimento
- `pnpm db:migrate`: migrações (Task 2)
