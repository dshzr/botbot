# Topologia: painel, API e proxy reverso

## Produção (um domínio, roteamento por caminho no proxy reverso — Easypanel/Traefik)

| Caminho no domínio público | Vai para | Observação |
|---|---|---|
| `/api/*` (inclui `/api/auth/*`) | contêiner `api` (Fastify) | direto, sem passar pelo Next |
| todo o resto | contêiner `web` (Next.js) | `next start`, sem reescrita de `/api` |

- O navegador chama `/api/...` na mesma origem do painel (`apiFetch` usa caminhos relativos), então o
  cookie de sessão é first-party nas duas topologias.
- Os componentes de servidor do Next chamam a API pela rede interna (`API_URL`), repassando o cookie.
- `WEB_URL` = domínio público (CORS e `trustedOrigins` do Better Auth).

## Ambiente de produção por contêiner

Antes de subir (ou atualizar) a `api`, rodar as migrations contra o banco de produção:
`DATABASE_URL=… pnpm db:migrate` (ou `node packages/db/src/migrate.ts`). O `apps/api/src/index.ts`
**não** aplica migrations; subir com o esquema desatualizado quebra as rotas.

### `api` (Fastify)

| Variável | Valor | Observação |
|---|---|---|
| `NODE_ENV` | `production` | cookies `Secure`; escuta em `0.0.0.0`; exige `SETUP_TOKEN` |
| `DATABASE_URL` | URL do Postgres | rede interna |
| `API_URL` | `https://<domínio público>` | base do Better Auth (`/api/auth`) e porta de escuta: sem porta na URL, escuta em 3001 |
| `WEB_URL` | `https://<domínio público>` | origem do painel: CORS, `trustedOrigins` e a checagem de `Origin` (CSRF) |
| `SETUP_TOKEN` | `openssl rand -base64 32` | **obrigatório**; pedido na tela `/configurar` |
| `TRUST_PROXY` | `1` | ver a regra abaixo |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` | |
| `BOTBOT_MASTER_KEY` | 32 bytes em base64 | `BOTBOT_MASTER_KEY_PREVIOUS` só durante rotação |
| `LOG_LEVEL` | `info` | opcional |
| `LOGIN_RATE_LIMIT` | `5` | opcional |

### `web` (Next.js, `next start`)

| Variável | Valor | Observação |
|---|---|---|
| `NODE_ENV` | `production` | desliga a reescrita `/api/*` do Next |
| `API_URL` | `http://api:3001` (rede interna) | só para os componentes de servidor; o navegador usa `/api` no mesmo domínio |
| `DEV_API_PROXY` | (vazio) | nunca ligar em produção |

O mesmo nome `API_URL` tem papéis diferentes: na `api` é o endereço público/base do Better Auth e
a porta de escuta; no `web` é o endereço interno pelo qual o servidor do Next chama a API.

## Regra do TRUST_PROXY (API)

- Produção: `TRUST_PROXY=1` — exatamente um salto confiável, o proxy reverso, que acrescenta o IP real do
  cliente ao `X-Forwarded-For`. O Fastify usa a **entrada mais à direita**; o que o cliente escreveu à
  esquerda é ignorado, então trocar o XFF não cria balde novo no rate limit do login.
- `true` ("confiar em todos") é recusado na validação do ambiente: pegaria a entrada mais à esquerda, forjável.
- Se houver mais de um proxy na frente (ex.: CDN + Traefik), usar o número exato de saltos ou a lista de
  IPs/CIDRs dos proxies.
- Dev local: vazio (desligado; `request.ip` é o IP da conexão).
- Teste: `apps/api/test/rate-limit-proxy.test.ts`.

## Por que o Next não faz proxy da API em produção

Pela reescrita do Next, todo login chegaria à API com o IP do servidor do Next: com `TRUST_PROXY` desligado
seria um balde só de rate limit (qualquer um bloqueia o login do dono); ligado, o proxy do Next repassa o
`X-Forwarded-For` do cliente sem tratar (forjável). Por isso a reescrita `/api/:path*` em
`apps/web/next.config.ts` só existe fora de produção (`next dev`) ou com `DEV_API_PROXY=1` (teste local de
um build). O E2E (`pnpm e2e`) roda em `next dev`.

## Desenvolvimento local

| Processo | Porta | Comando |
|---|---|---|
| web (Next, com reescrita `/api/*` → API) | 3000 | `pnpm --filter @botbot/web dev` |
| api | 3001 | `pnpm --filter @botbot/api dev` |
| E2E: web / api / banco | 3200 / 3201 / `botbot_e2e` | `pnpm e2e` |
