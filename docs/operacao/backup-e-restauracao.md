# Backup e restauração

O worker faz, todo dia, um backup do Postgres e um espelho dos arquivos no MinIO. Este documento
explica o que é guardado, onde, e como voltar um backup passo a passo.

## O que roda e quando

| Item | Valor |
| --- | --- |
| Liga/desliga | `BACKUP_ENABLED` (padrão `false` em dev; `true` no compose de produção) |
| Horário | `BACKUP_CRON` (padrão `0 3 * * *`) no fuso `BACKUP_TZ` (padrão `America/Sao_Paulo`) |
| Onde | bucket `BACKUP_BUCKET` (padrão `backups`) do mesmo MinIO dos arquivos |
| Dump | `postgres/AAAA-MM-DD.dump` (data no fuso `BACKUP_TZ`), formato custom do `pg_dump` |
| Retenção | os **14** dumps mais novos (pela data do nome); os mais velhos são apagados |
| Espelho dos arquivos | `files-mirror/<chave>`, só com `FILES_DRIVER=s3` |

Detalhes que importam:

- **Agendamento.** É um job `backup-daily` da fila `backup` (BullMQ), com um só agendamento mesmo
  com vários workers.
  - Com `BACKUP_ENABLED=false`, nada é agendado e um agendamento antigo é removido.
  - O worker roda um backup por vez.
- **Credenciais.** O `pg_dump` recebe as credenciais do `DATABASE_URL` só por variáveis de
  ambiente (`PGPASSWORD` etc.). Nunca vão pela linha de comando nem pelo log.
- **Arquivo temporário.** O dump é gravado numa pasta temporária, que é apagada no fim, mesmo
  com erro.
- **Ordem segura.** A retenção só apaga dumps antigos **depois** que o novo foi enviado.
  - Se o envio falhar, o job falha com "falha no backup" no log e nada é apagado.
  - Rodar duas vezes no mesmo dia sobrescreve o dump do dia.
- **Espelho dos arquivos.**
  - Copia só o que falta ou mudou (comparando ETag e tamanho).
  - Nunca apaga do espelho: um arquivo apagado no painel continua recuperável ali.
  - Com `FILES_DRIVER=disk`, o espelho é pulado e o log diz isso. Nesse caso, a pasta `FILES_DIR`
    precisa de backup próprio (do volume).
- **Partida do worker.** Com `BACKUP_ENABLED=true`, o worker exige `S3_ENDPOINT`,
  `S3_ACCESS_KEY_ID` e `S3_SECRET_ACCESS_KEY`, mesmo com `FILES_DRIVER=disk`. Sem elas, não sobe
  e diz quais faltam.
- **Cliente do Postgres.** O `pg_dump` precisa estar no PATH do worker, ou em `PG_DUMP_BIN`.
  - A versão do cliente deve ser igual ou maior que a do servidor.
  - Testado com cliente 18 contra servidor 17.

### Conferir que está rodando

- **No log do worker:**
  - na partida: `backup diário agendado`;
  - a cada dia: `dump do banco enviado`, `espelho de arquivos atualizado` (ou `... pulado`) e
    `backup concluído`;
  - em caso de falha: `falha no backup`, com o motivo sem segredos.
- **No MinIO:** o bucket `backups` deve ter `postgres/<hoje>.dump` e no máximo 14 dumps diários.

## Restaurar o banco

O script `scripts/restore-backup.sh` baixa o dump do dia pedido e roda
`pg_restore --no-owner --exit-on-error` num banco **vazio**.

- Se o destino tiver qualquer tabela, ele recusa, sai com código 2 e não altera nada.
- Ele lê do ambiente (ou do `.env` na raiz do repositório):
  - `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`;
  - `BACKUP_BUCKET` (padrão `backups`);
  - `PG_RESTORE_BIN` (padrão `pg_restore` do PATH).

Passo a passo (produção):

1. **Escolha o dia.** Liste os dumps no console do MinIO (bucket `backups`, pasta `postgres/`) e
   anote a data, por exemplo `2026-12-14`.
2. **Pare quem escreve no banco.** Pare a API e o worker. Assim ninguém grava durante a troca e o
   backup das 03:00 não roda no meio.
3. **Crie um banco vazio.** Exemplo no container do Postgres:
   `createdb -U botbot botbot_restaurado`. O dono deve ser o usuário do app; o restore usa
   `--no-owner`, então os objetos ficam com o usuário que restaura.
4. **Restaure.** Dentro do container do worker (que tem o cliente do Postgres e as `S3_*`), passe o
   destino por variável de ambiente, que não aparece no `ps`:

   ```sh
   RESTORE_DATABASE_URL='postgres://botbot:SENHA@postgres:5432/botbot_restaurado' \
     scripts/restore-backup.sh 2026-12-14
   ```

   - Também aceita o destino como 2º argumento: `scripts/restore-backup.sh 2026-12-14 <URL>`.
     Nesse caso a URL aparece no `ps` enquanto o script começa.
   - Sem destino, usa o `DATABASE_URL`, que só funciona se esse banco estiver vazio.
   - Códigos de saída:
     - `0` deu certo;
     - `2` destino não vazio (nada alterado);
     - `64` uso errado;
     - `1` outro erro (backup inexistente, MinIO fora do ar, falha do `pg_restore`). Se a falha
       veio no meio do `pg_restore`, apague o banco parcial e repita.
5. **Aponte o app.** Troque o `DATABASE_URL` da API e do worker para o banco restaurado, ou renomeie
   os bancos (`ALTER DATABASE botbot RENAME TO botbot_antigo;` e
   `ALTER DATABASE botbot_restaurado RENAME TO botbot;`, sem conexões abertas).
6. **Rode as migrations e suba a API e o worker.** Se o dump é de uma versão anterior do app, rode
   as migrations (`pnpm db:migrate` com o `DATABASE_URL` novo) antes de subir: só as que faltam
   são aplicadas.
7. **Verifique:**
   - a API responde e o painel abre e aceita login;
   - abra um workspace e confira contatos, conversas e FAQ do dia do backup;
   - no log do worker, `worker de conhecimento no ar` e `backup diário agendado`.
8. **Guarde o banco antigo** (`botbot_antigo`) até ter certeza de que está tudo certo. Só depois
   apague.

> O que entrou no banco depois do horário do backup é perdido: o dump é uma foto do momento em
> que rodou.

## Restaurar os arquivos (espelho)

Com `FILES_DRIVER=s3`, o bucket de backup tem `files-mirror/<chave>` com a mesma chave do bucket
de arquivos (`S3_BUCKET`). O espelho é a cópia mais recente de cada arquivo, inclusive dos
apagados depois.

1. Com o `mc` (cliente do MinIO), aponte um alias para o servidor:
   `mc alias set botbot http://minio:9000 <S3_ACCESS_KEY_ID> <S3_SECRET_ACCESS_KEY>`.
   Rode isso num shell do servidor, não num chat nem num ticket.
2. Copie o espelho de volta para o bucket de arquivos, sem apagar nada do destino:
   `mc mirror botbot/backups/files-mirror/ botbot/botbot-files/`.
   - Para voltar um arquivo só: `mc cp botbot/backups/files-mirror/<chave> botbot/botbot-files/<chave>`.
3. Não é preciso reiniciar nada: a API lê os arquivos do bucket a cada pedido.

## Testar a restauração de vez em quando

Uma vez por mês, restaure o dump mais novo num banco descartável (passos 3 e 4 com
`botbot_teste_restore`). Confira algumas tabelas e apague o banco. Backup que nunca foi restaurado
não é backup.

## Limites conhecidos

- **Tamanho do dump.** O envio é uma única requisição ao MinIO, com limite de 5 GB por objeto. O
  Botbot está bem abaixo disso. Acima, seria preciso envio em partes (multipart).
- **Mesmo servidor.** Os backups ficam no mesmo MinIO (e no mesmo servidor) que os dados. Isso
  protege contra erro humano e banco corrompido, mas não contra perder o servidor inteiro. Copiar o
  bucket `backups` para fora (outro provedor) é o próximo passo.
