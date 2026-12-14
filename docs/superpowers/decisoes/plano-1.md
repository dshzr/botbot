# Plano 1 — decisões tomadas durante a execução e pendências menores

Gerado do ledger da execução (14/12/2026). Revisão final: limpa depois de uma rodada de correções.

## Decisões (Ruling)

- Ruling: memberships.user_id is text without FK in T2; T5 migration adds the FK to Better Auth's user table — T2 cannot reference a table T5 creates — cost if wrong: one extra migration.
- Ruling: 'fake' is a plain enum value in DB; rejection outside NODE_ENV=test lives in createProvider and the API (T6) — env checks don't belong in schema — cost: none.
- Ruling: setup (T5) and Better Auth use an unscoped db module `apps/api/src/services/bootstrap.ts`; every domain route still uses scoped() — spec's isolation targets domain data — cost: reviewer must check no domain route uses it.
- Ruling: T1 skips `git init` (done; branch plano-1-fundacao-e-atendentes), extends existing .gitignore — cost: none.
- Ruling: Node 22 LTS instead of 26 (only 22 installed; AI SDK 7 floor) — plan and spec updated — cost: trivial bump later.
- Ruling: local dev on this machine uses VALKEY_PORT=6390 in .env (defaults stay 5432/6379) — conflict is machine-specific — cost: none. Later dispatches must mention it.
- Ruling: ai_models_cache gets workspace_id + scoped().providers.modelsCache.{get,put} — spec rule "every domain table has workspace_id, reached via scoped()" beats the brief's column list — cost if wrong: one column + 2 methods.
- Ruling: fix the plan's test with a real bit-flip (plus tag and IV) — spec wants tamper detection proven, not flaky — cost: none. Fix round 1 dispatched (FIX_BASE c1b23a3).
- Ruling: Better Auth tables in packages/db/src/schema/auth.ts + new migration adding memberships.user_id FK; bootstrap.ts is the only unscoped access; setup race-safe in one transaction; temp-DB helper moved to @botbot/db/testing — cost if wrong: small refactor.
- Ruling: S3 fixed now — SETUP_TOKEN required in production, optional in dev, constant-time header check — spec's single-owner setup stays, a fresh VPS must not be claimable — cost: one env var at deploy.
- Ruling: fix S5 hardening now (block link-local/metadata always, reject query/fragment/userinfo in baseUrl, no raw upstream body, 5 MB cap, cache invalidation on baseUrl/secret change, invalid JSON fixed message) — private/loopback stay allowed because Ollama runs on Docker network/Mac per spec — cost: small; DNS-rebinding pinning deferred to Plan 6 SSRF guard.
- Ruling: DNS pinning moved from Plan 6 into Task 6 (undici connect.lookup dispatcher in ssrf.ts, reusable) — cheap now, removes TOCTOU — cost: small.
- Ruling: also fix now — step-limit without text → handoff "limite_de_passos"; pass config.model.effort via AI SDK reasoning option; usage sums all attempts; tool results under "data not orders"; escape </referencia> — spec-backed and cheap — cost: small.
- Ruling: run one small hardening round anyway (image data: validation at API from security scan, SSE ping, versions parseStoredConfig, foreign fallback test, sanitized log) — cheap and closes the scan finding — cost: one extra round.
- Ruling: production topology = reverse proxy routes /api/* on the same domain straight to the API (TRUST_PROXY=1 hop); Next rewrite dev-only; TRUST_PROXY must be a hop count; documented in docs/operacao/topologia.md — avoids Next forwarding client XFF — cost: Plan 7 deploy must configure path routing.
- Ruling: one polish round (avatar preview only for valid http(s) debounced; keep edits typed during save; Versões "Ver"; e2e isolation; ChoiceList bg) — user asked for "perfeito" — cost: one round.
- Ruling: one fix wave with all of the above; deferred: live step streaming, agent_runs cascade (Plan 4 decision) — cost: one wave.

## Pendências menores adiadas

- Task 1: minor (deferred): TypeScript ^7.0.2 (native) and pnpm 11 are very new — suspect first if Next/Drizzle tooling friction.
- Task 1: minor (deferred): root config files not covered by any tsconfig include.
- Task 1: minor (deferred): existing postgres-data volume keeps old password — README note.
- Task 1: minor (deferred): valkey password visible in container cmdline (dev only).
- Task 2: minor (deferred): DB-level isolation — composite FKs (attendant_id, workspace_id) → attendants(id, workspace_id).
- Task 2: minor (deferred): enums are text without CHECK constraints.
- Task 2: minor (deferred): migrate.ts entrypoint guard should use pathToFileURL.
- Task 2: minor (deferred): `node src/migrate.ts` needs Node >=22.18 (type stripping); engines says >=22.
- Task 2: minor (deferred): ownership check-then-write not atomic (attendants.update, modelsCache.put); no DB-level guarantee.
- Task 2: minor (deferred): migration 0001 adds NOT NULL workspace_id without backfill (table empty everywhere today).
- Task 3: minor (deferred): base64url decoding permissive (non-canonical blob fields/master key accepted).
- Task 3: minor (deferred): last4 returns whole secret when <=4 chars; test name misleading.
- Task 3: minor (deferred): keyId 8-hex collision picks first key (2^-32).
- Task 3: minor (deferred): invalid previous-key error doesn't say which position.
- Task 4: minor (deferred): tests don't assert tools.builtin and multimodal defaults (only circular toEqual).
- Task 4: minor (deferred): fallback partial/empty-id rejection untested; non-integer counters untested.
- Task 4: minor (deferred): empty strings in keywords/faqIds rejected — API/editor (Task 8/10) must trim/filter blanks before save.
- Task 5: minor (deferred): getSession in hook doesn't renew session cookie (updateAge lost).
- Task 5: minor (deferred): setup.test.ts tests depend on order/shared state.
- Task 5: minor (deferred): @botbot/db/testing exported from runtime package imports vitest.
- Task 5: minor (deferred): auth schema hand-written (checked against get-tables), migration auto-named.
- Task 5: minor (deferred): safeErr keeps cause.message for non-query driver errors (may echo input values).
- Task 5: minor (deferred): OPTIONS shortcut in preHandler would skip session on a future non-public OPTIONS route.
- Task 5: minor (deferred): POST /api/setup has no own rate limit (token >=16 chars).
- Task 5: minor (deferred): any future public route (health, static) needs config.public — deny by default applies to all paths.
- Task 6: minor (deferred): redactSecret partial coverage only for 12+ char secrets.
- Task 6: minor (deferred): vision/tools heuristics when provider doesn't report.
- Task 6: minor (deferred): guardedFetch (AI SDK chat path) has no response-size cap — Task 7 streaming.
- Task 6: minor (deferred): AI SDK APICallError.responseBody must not reach API clients (Task 7/8).
- Task 6: minor (deferred): 4xx error handler still sends err.message.
- Task 6: minor (deferred): createGuardedFetch drops method/headers/body of a Request object input (fine today; matters if Plan 6 reuses).
- Task 6: minor (deferred): guardedLookup ignores options.family when all=false; ENOTFOUND error lacks code.
- Task 6: minor (deferred): engines >=22 but undici 8 needs >=22.19 (and migrate needs >=22.18) — bump engines/.nvmrc/Docker image.
- Task 7: minor (deferred): retry re-runs extra tools; failed-attempt steps discarded — Plan 6 needs idempotency or logging.
- Task 7: minor (deferred): token budget ignores tool definitions and images.
- Task 7: minor (deferred): error path returns usage by reference (copy like finish).
- Task 7: minor (deferred): neutralizeDelimiters misses "< /referencia".
- Task 7: minor (deferred): guardedDownload test only asserts rejects.toThrow().
- Task 7: minor (deferred): timed-out tool execute not cancelled (BotTool has no signal).
- Task 8: minor (deferred): ?q= >200 silently ignored; PUT accepts foreign providerId (never used, 409 later) — early 400 would be clearer.
- Task 8: minor (deferred): completion log skipped if runs.insert/end fails; completion-log test order-dependent.
- Task 9: minor (deferred): mobile tab bar icon-only <640px; no workspace/user name on mobile; layout guard not re-run on client nav; theme radiogroup lacks arrow keys; Biome overrides also cover restyled primitives; muted-foreground light contrast ~3.4:1 (from design note).
- Task 9: minor (deferred): TRUST_PROXY=TRUE uppercase not refused (parsed as IP list); apiFetch guard allows same-origin /api/../x.
- Task 10: minor (deferred): unsaved guard misses browser Back and button navigation (Sair); grid lacks select-all/per-card actions; effort shown even when model doesn't support it.
- Task 11: minor (deferred): no UI test for image attach/stop/retry.
- Task 11: minor (deferred): adversarial control-char history could exceed 16 MiB bodyLimit by ~1.7 MiB (API answers 413).
- Final review: fix wave re-review clean (12/12 FIXED, 0 Critical/Important). Residual minors deferred: multipart needs 415 exception (Plan 2 T7 covers); reply.raw.destroyed check before close listener; set-cookie on 401; .claude/ fully ignored; UI can't remove a provider key.
