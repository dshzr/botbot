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
