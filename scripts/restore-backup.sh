#!/bin/sh
# Restaura o backup diário do Postgres guardado no MinIO num banco VAZIO.
#   scripts/restore-backup.sh <AAAA-MM-DD> [DATABASE_URL_DESTINO]
# Prefira passar o destino por RESTORE_DATABASE_URL (variável de ambiente): argumento de linha de
# comando aparece no `ps`. Passo a passo em docs/operacao/backup-e-restauracao.md.
set -eu

if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "uso: scripts/restore-backup.sh <AAAA-MM-DD> [DATABASE_URL_DESTINO]" >&2
  exit 64
fi

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
DATE=$1
if [ "$#" -eq 2 ]; then
  # Sai da linha de comando já aqui: o node recebe a URL só pelo ambiente.
  RESTORE_DATABASE_URL=$2
  export RESTORE_DATABASE_URL
  set -- "$DATE"
fi

cd "$ROOT"
exec node --env-file-if-exists=.env apps/worker/src/restore-cli.ts "$DATE"
