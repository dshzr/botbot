/**
 * `claude` falso para os testes da API (rodado por um lançador `sh` com `node`).
 * - `--version` → versão fixa.
 * - `auth status --json` → `loggedIn` conforme o marcador na pasta de credenciais.
 * - `auth login --claudeai` → imprime ruído (com texto parecido com token), o link e o pedido de
 *   código; com o código certo grava o marcador e sai com 0; com outro sai com 1.
 * - `auth logout` → apaga o marcador e registra a chamada em `FAKE_DIR`.
 * Variável `FAKE_DIR` (do lançador): onde gravar o pid do login (`claude-login.pid`, o último, e
 * `claude-login.pids`, todos) e o registro do logout. Com `claude-no-link` em `FAKE_DIR`, o login
 * só imprime ruído e nunca mostra o link.
 */
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
const configDir = process.env.CLAUDE_CONFIG_DIR ?? "";
const fakeDir = process.env.FAKE_DIR ?? "";
const marker = join(configDir, "fake-logged-in");

const LOGIN_URL = "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=fake-state";
const RIGHT_CODE = "codigo-certo";
const ACCOUNT = "conta@example.com";
const LEAK = "sk-ant-oat01-VAZAMENTOclaude0123456789abcdef";

const out = (s: string) => process.stdout.write(s);

if (args[0] === "--version") {
  out("2.1.347 (Claude Code)\n");
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "status") {
  const loggedIn = existsSync(marker);
  out(
    `${JSON.stringify({ loggedIn, authMethod: loggedIn ? "claude.ai" : "none", email: loggedIn ? readFileSync(marker, "utf8") : undefined })}\n`,
  );
  process.exit(loggedIn ? 0 : 1);
}

if (args[0] === "auth" && args[1] === "logout") {
  rmSync(marker, { force: true });
  writeFileSync(join(fakeDir, "claude-logout.called"), "1");
  out(`Successfully logged out ${LEAK}\n`);
  process.exit(0);
}

if (args[0] === "auth" && args[1] === "login") {
  writeFileSync(join(fakeDir, "claude-login.pid"), String(process.pid));
  appendFileSync(join(fakeDir, "claude-login.pids"), `${process.pid}\n`);
  out(`\u001b[2mdebug: refresh_token=${LEAK}\u001b[0m\n`);
  if (existsSync(join(fakeDir, "claude-no-link"))) {
    out("Starting local server…\n");
    setInterval(() => {}, 60_000);
  } else {
    out("Opening browser to sign in…\n");
    out(`Browser didn't open? Use the url below to sign in:\n\n${LOGIN_URL}\n\n`);
    out("Paste code here if prompted > ");
    const rl = createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (line.trim() === RIGHT_CODE) {
        writeFileSync(marker, ACCOUNT);
        out(`Login successful. access_token=${LEAK}\n`);
        process.exit(0);
      }
      process.stderr.write(`OAuth error: invalid code (${LEAK})\n`);
      process.exit(1);
    });
    // Sem código, espera para sempre (login abandonado).
    setInterval(() => {}, 60_000);
  }
} else if (!(args[0] === "auth")) {
  process.stderr.write(`fake-claude: comando desconhecido ${args.join(" ")}\n`);
  process.exit(2);
}
