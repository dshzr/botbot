#!/usr/bin/env bash
# Regenera os tipos do protocolo do `codex app-server` a partir do binário fixado de @openai/codex.
# Rodar com HOME e CODEX_HOME vazios para não tocar a configuração de ninguém.
set -euo pipefail

cd "$(dirname "$0")/.."
OUT="src/providers/codex/protocol"
BIN="$(node --input-type=module -e 'import { bundledCodexBin } from "./src/providers/codex/bin.ts"; console.log(bundledCodexBin())')"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

rm -rf "$OUT"
mkdir -p "$OUT"
HOME="$TMP" CODEX_HOME="$TMP" "$BIN" app-server generate-ts --out "$OUT"
HOME="$TMP" CODEX_HOME="$TMP" "$BIN" --version > "$OUT/CODEX_VERSION"
