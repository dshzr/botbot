import { tmpdir } from "node:os";
import { join } from "node:path";
// Portas próprias do E2E, para não brigar com `pnpm dev` (3000/3001).
export const E2E_WEB_URL = "http://localhost:3200";
export const E2E_API_URL = "http://localhost:3201";
export const E2E_DB_NAME = "botbot_e2e";

// O worker do E2E usa embeddings falsos e uma pasta de arquivos temporária; a API (que grava os
// uploads) e o worker precisam apontar para a mesma pasta e para a mesma chave mestra.
export const E2E_FILES_DIR = join(tmpdir(), "botbot-e2e-files");
export const E2E_MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
// Banco lógico 15 do Valkey: não cruza com a fila de um `pnpm dev` rodando em paralelo.
export const E2E_VALKEY_DB = 15;

// Assinaturas no E2E: dados (credenciais falsas) e lançadores dos CLIs falsos da API
// (`claude`/`codex`, ver apps/api/test/fixtures), que gravam seus marcadores em FAKE_CLI_DIR.
export const E2E_DATA_DIR = join(tmpdir(), "botbot-e2e-data");
export const E2E_FAKE_CLI_DIR = join(tmpdir(), "botbot-e2e-fake-cli");
