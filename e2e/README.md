# E2E

Playwright contra API (3201), worker, serviço do WhatsApp em modo falso e web (3200), com banco
`botbot_e2e` recriado a cada rodada e Valkey lógico 15. Rode sob a trava:

```sh
mkdir /tmp/botbot-e2e.lock && trap 'rmdir /tmp/botbot-e2e.lock' EXIT
pnpm --filter @botbot/e2e exec playwright test
```

## Harness do WhatsApp (`WHATSAPP_FAKE_SOCKET=1`)

Só existe com `NODE_ENV=test` e `WHATSAPP_FAKE_SOCKET=1` (a API e o serviço recusam a variável fora
de teste; sem ela as rotas abaixo respondem 404). O serviço `whatsapp` usa um socket falso: nunca
abre conexão com o WhatsApp. `start-api.ts` e `start-whatsapp.ts` já ligam tudo.

Fluxo da tela (logado como dono, mesmo cookie e `Origin` do painel):

1. `POST /api/inboxes` `{ "name": "Zap", "channel": "whatsapp_qr" }` → 201, `config.status`
   `desconectado`.
2. `POST /api/inboxes/:id/whatsapp/connect` → 202. O WebSocket recebe `whatsapp.qr`
   `{ inboxId, qr: "2@botbot-fake-qr-<n>" }` e `inbox.updated` com `config.status`
   `aguardando_leitura`. (Com `pair` `{ phone }`, chega `whatsapp.pairing_code`
   `{ inboxId, code: "ABCD1234" }`.)
3. **Ler o QR:** `POST /api/test/whatsapp/:id/scan` `{ "phone": "+5511987654321", "name": "Loja" }`
   → 202. Chega `inbox.updated` com `config.status: "conectado"`, `phone` e `displayName`.
4. **Mensagem de um contato:** `POST /api/test/whatsapp/:id/inbound`
   `{ "from": "+5511988887777", "text": "Oi", "name": "Maria" }` → 202. Entra como mensagem
   recebida normal (contato, conversa e eventos `conversation.*`/`message.*`), pelo mesmo caminho
   do Baileys.

Erros das rotas de teste: 404 (caixa inexistente ou de outro workspace), 409 `canal_errado` (não é
`whatsapp_qr`), 400 `telefone_invalido` (`phone`/`from` fora de `+` e 10 a 15 dígitos; espaços,
traços e parênteses são removidos), 400 `invalid_body` (`text` vazio). O `scan`/`inbound` só age se
a caixa já tem socket (depois do `connect`/`pair`); senão o serviço ignora com log.
