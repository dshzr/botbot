import {
  ABORTED_ERROR,
  CHATGPT_NOT_CONNECTED_MESSAGE,
  type ChatMessage,
  CLAUDE_NOT_CONNECTED_MESSAGE,
  MAX_IMAGE_BYTES,
  type ModelProvider,
  ProviderConfigError,
  redactSecret,
  runTurn,
  sanitizeError,
  type TurnResult,
} from "@botbot/agent";
import { maybeSendOutOfHours, sendOutbound } from "@botbot/channels";
import {
  type AttendantConfig,
  decryptSecret,
  isUnknownReply,
  isWithinSchedule,
  keywordHandoff,
  nextUnknownStreak,
  previousConversationSummary,
  sameMessageText,
  shouldBotReply,
  unknownStreakTriggers,
} from "@botbot/core";
import {
  type aiProviders,
  type conversations,
  type inboxes,
  type messages,
  type Scoped,
  SUBSCRIPTION_KINDS,
  type SubscriptionKind,
  scoped,
} from "@botbot/db";
import { type Embedder, prepareKnowledge, workspaceEmbedder } from "@botbot/knowledge";
import { type InboundJob, scheduleAutoReturn } from "@botbot/queue";
import { type LoadedAttendant, loadAttendant } from "./attendant.ts";
import type { IngestDeps, PipelineDeps } from "./deps.ts";
import { emit } from "./events.ts";

type Conversation = typeof conversations.$inferSelect;
type Inbox = typeof inboxes.$inferSelect;
type Message = typeof messages.$inferSelect;
type ProviderRow = typeof aiProviders.$inferSelect;

export const DOCUMENT_ACK = "Recebi o arquivo.";
export const AUDIO_NOTICE = "Ainda não consigo ouvir áudios, pode escrever?";
export const CONTEXT_TOKEN_BUDGET = 24_000;
const SEARCH_TIMEOUT_MS = 10_000;
const HISTORY_LIMIT = 200;
const PREVIOUS_LIMIT = 50;
const MAX_RUN_ERROR_CHARS = 500;
const HOUR_MS = 3600_000;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Motivos de passagem decididos aqui (os do modelo vêm do `runTurn`). */
export const HANDOFF_REASONS = {
  keyword: "palavra_chave",
  unknown: "respostas_sem_saber",
  toolFailure: "falha_de_ferramenta",
  noModel: "atendente_sem_modelo",
} as const;

const NOT_CONNECTED: Record<SubscriptionKind, string> = {
  claude_subscription: CLAUDE_NOT_CONNECTED_MESSAGE,
  chatgpt_subscription: CHATGPT_NOT_CONNECTED_MESSAGE,
};
const isSubscriptionKind = (kind: string): kind is SubscriptionKind =>
  (SUBSCRIPTION_KINDS as readonly string[]).includes(kind);

/**
 * Bloco novo: mensagens do contato depois da última mensagem de saída (bot, pessoa ou sistema).
 * O resto é histórico.
 */
export function splitPending(all: Message[]): { history: Message[]; block: Message[] } {
  let i = all.length;
  while (i > 0 && all[i - 1]?.direction === "in") i--;
  return { history: all.slice(0, i), block: all.slice(i) };
}

type Ctx = {
  deps: PipelineDeps;
  s: Scoped;
  conversation: Conversation;
  inbox: Inbox;
  loaded: LoadedAttendant;
  timezone: string;
};

type Gate = { ok: true } | { ok: false; reason: string };

/** `shouldBotReply` com o estado relido do banco e a contagem da última hora (R-L). */
export async function botGate(
  deps: Pick<PipelineDeps, "now">,
  s: Scoped,
  conversationId: string,
  config: AttendantConfig,
  timezone: string,
  opts: {
    excludeMessageId?: string;
    /** Estado que este turno mesmo colocou (passagem ou encerramento): conta como `bot`. */
    allowState?: "humano" | "encerrada";
  } = {},
): Promise<Gate & { conversation: Conversation | null; inbox: Inbox | null }> {
  const conversation = await s.conversations.get(conversationId);
  const inbox = conversation ? await s.inboxes.get(conversation.inboxId) : null;
  if (!conversation || !inbox) {
    return { ok: false, reason: "conversa_encerrada", conversation, inbox };
  }
  if (inbox.status !== "ativa")
    return { ok: false, reason: "caixa_encerrada", conversation, inbox };
  const now = deps.now();
  const replies = await s.messages.countBotRepliesSince(
    conversation.contactId,
    new Date(now.getTime() - HOUR_MS),
    opts.excludeMessageId ? { excludeId: opts.excludeMessageId } : {},
  );
  const verdict = shouldBotReply({
    mode: inbox.mode,
    withinSchedule: isWithinSchedule(inbox.schedule, timezone, now),
    conversationState:
      opts.allowState && conversation.state === opts.allowState ? "bot" : conversation.state,
    repliesLastHour: replies,
    maxPerHour: config.safety.maxMessagesPerContactPerHour,
  });
  return { ...verdict, conversation, inbox };
}

export async function workspaceTimezone(s: Scoped): Promise<string> {
  return (await s.workspace.get())?.timezone ?? "America/Sao_Paulo";
}

/**
 * Passa a conversa para a equipe: estado `humano` (só se ainda estava com o bot), mensagem de
 * passagem da caixa (autor sistema), eventos e o timer da volta automática.
 */
export async function applyHandoff(
  deps: PipelineDeps | IngestDeps,
  s: Scoped,
  inbox: Inbox,
  conversationId: string,
  reason: string,
): Promise<boolean> {
  const updated = await claimHandoff(s, conversationId, reason);
  if (!updated) return false;
  await finishHandoff(deps, s, inbox, updated, reason);
  return true;
}

/** CAS `bot` → `humano`: `null` se a conversa já saiu do bot (pessoa assumiu, encerrou). */
async function claimHandoff(s: Scoped, conversationId: string, reason: string) {
  const updated = await s.conversations.setState(conversationId, "humano", {
    handoffReason: reason,
    ifState: "bot",
  });
  if (updated) await s.conversations.update(conversationId, { unknownStreak: 0 });
  return updated;
}

/** Depois do CAS: mensagem de passagem (sistema), eventos e o timer da volta automática. */
async function finishHandoff(
  deps: PipelineDeps | IngestDeps,
  s: Scoped,
  inbox: Inbox,
  updated: Conversation,
  reason: string,
): Promise<void> {
  const conversationId = updated.id;
  const text = inbox.handoffMessage.trim();
  if (text) await sendOutbound(deps, s, updated, { author: "system", text });
  await emit(deps, s.workspaceId, "conversation.handoff", { conversationId, reason });
  await emit(deps, s.workspaceId, "conversation.updated", { conversation: updated });
  if (inbox.autoReturnHours) {
    await scheduleAutoReturn(
      deps.queues.timers,
      { workspaceId: s.workspaceId, conversationId, since: deps.now().toISOString() },
      inbox.autoReturnHours * HOUR_MS,
    );
  }
}

export type ClosedBy = "bot" | "human" | "system";

/**
 * CAS para `encerrada`. O bot só encerra conversa que ainda está com ele; pessoa ou sistema
 * encerram de `bot` ou `humano`. `null` = já estava encerrada ou o estado mudou no meio.
 */
async function claimClose(s: Scoped, conversationId: string, by: ClosedBy) {
  if (by === "bot")
    return s.conversations.setState(conversationId, "encerrada", { ifState: "bot" });
  const current = await s.conversations.get(conversationId);
  if (!current || current.state === "encerrada") return null;
  return s.conversations.setState(conversationId, "encerrada", { ifState: current.state });
}

/**
 * Depois do CAS: despedida do atendente (`safety.farewellMessage`, autor sistema), a não ser que
 * seja igual à resposta final que acabou de sair; e o evento da conversa.
 */
async function finishClose(
  deps: PipelineDeps | IngestDeps,
  s: Scoped,
  closed: Conversation,
  farewell: string | null | undefined,
  finalReply: string | null,
): Promise<void> {
  const text = farewell?.trim();
  if (text && !(finalReply && sameMessageText(finalReply, text))) {
    await sendOutbound(deps, s, closed, { author: "system", text });
  }
  await emit(deps, s.workspaceId, "conversation.state", {
    conversationId: closed.id,
    state: "encerrada",
  });
  await emit(deps, s.workspaceId, "conversation.updated", { conversation: closed });
}

/**
 * Encerra a conversa e envia a despedida do atendente. Reutilizável pelo botão "Encerrar" da API
 * (Task 6). Devolve a conversa encerrada, ou `null` se não havia o que encerrar.
 */
export async function closeConversation(
  deps: PipelineDeps | IngestDeps,
  workspaceId: string,
  conversationId: string,
  by: ClosedBy,
): Promise<Conversation | null> {
  const s = scoped(deps.db, workspaceId);
  const closed = await claimClose(s, conversationId, by);
  if (!closed) return null;
  const inbox = await s.inboxes.get(closed.inboxId);
  const loaded = await loadAttendant(s, inbox?.attendantId ?? closed.attendantId);
  await finishClose(deps, s, closed, loaded?.config.safety.farewellMessage, null);
  return closed;
}

type Built = { row: ProviderRow; provider: ModelProvider; secret: string | null };

async function buildProvider(ctx: Ctx, providerId: string | null): Promise<Built | null> {
  if (!providerId) return null;
  const row = await ctx.s.providers.get(providerId).catch(() => null);
  if (!row) return null;
  const secret = row.secretEnc ? decryptSecret(row.secretEnc, ctx.deps.keys) : null;
  try {
    const provider = ctx.deps.createProvider(
      { id: row.id, workspaceId: row.workspaceId, kind: row.kind, baseUrl: row.baseUrl, secret },
      ctx.deps.providerOptions,
    );
    return { row, provider, secret };
  } catch (err) {
    if (err instanceof ProviderConfigError) return null;
    throw err;
  }
}

async function recordRun(
  ctx: Ctx,
  run: {
    providerKind: string;
    model: string;
    result?: TurnResult | null;
    durationMs?: number;
    status?: "ok" | "error" | "fallback";
    error?: string | null;
    skippedReason?: string | null;
  },
) {
  const { result } = run;
  const billing = (SUBSCRIPTION_KINDS as readonly string[]).includes(run.providerKind)
    ? "subscription"
    : "api";
  return ctx.s.runs.insert({
    attendantId: ctx.loaded.attendant.id,
    attendantVersionId: ctx.loaded.version.id,
    conversationId: ctx.conversation.id,
    providerKind: run.providerKind,
    billing,
    model: result?.model ?? run.model,
    inputTokens: result?.usage.inputTokens ?? 0,
    outputTokens: result?.usage.outputTokens ?? 0,
    costUsd: null,
    durationMs: run.durationMs ?? 0,
    status: run.status ?? result?.status ?? "ok",
    error: run.error ?? null,
    skippedReason: run.skippedReason ?? null,
  });
}

async function providerKindOf(ctx: Ctx): Promise<string> {
  const id = ctx.loaded.config.model.providerId;
  const row = id ? await ctx.s.providers.get(id).catch(() => null) : null;
  return row?.kind ?? "nenhum";
}

/** Turno pulado por uma regra de envio: registra o motivo e, se couber, o aviso de fora do horário. */
async function skip(ctx: Ctx, reason: string, extra: Parameters<typeof recordRun>[1] | null) {
  await recordRun(
    ctx,
    extra ?? {
      providerKind: await providerKindOf(ctx),
      model: ctx.loaded.config.model.model ?? "nenhum",
      skippedReason: reason,
    },
  );
  if (reason === "conversa_com_humano" || reason === "caixa_modo_humano") {
    const conversation = await ctx.s.conversations.get(ctx.conversation.id);
    const inbox = await ctx.s.inboxes.get(ctx.inbox.id);
    if (conversation && inbox) await maybeSendOutOfHours(ctx.deps, ctx.s, inbox, conversation);
  }
}

async function imagesOf(ctx: Ctx, m: Message): Promise<ChatMessage["images"]> {
  if (m.kind !== "image" || !m.mediaId || !ctx.loaded.config.multimodal.images) return undefined;
  try {
    const media = await ctx.s.media.get(m.mediaId);
    if (!media || !IMAGE_TYPES.has(media.mediaType) || media.sizeBytes > MAX_IMAGE_BYTES) {
      return undefined;
    }
    const bytes = await ctx.deps.files.get(media.fileKey);
    const url = `data:${media.mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
    return [{ url, mediaType: media.mediaType }];
  } catch (err) {
    ctx.deps.log.warn(
      { errorType: err instanceof Error ? err.name : typeof err },
      "imagem ilegível",
    );
    return undefined;
  }
}

const toRole = (m: Message): ChatMessage["role"] | null =>
  m.author === "contact"
    ? "contact"
    : m.author === "bot"
      ? "attendant"
      : m.author === "human"
        ? "human"
        : null;

async function previousSummary(ctx: Ctx): Promise<string | null> {
  const prev = await ctx.s.conversations.previousFor(
    ctx.conversation.contactId,
    ctx.conversation.id,
  );
  if (!prev) return null;
  const msgs = await ctx.s.messages.listFor(prev.id, { limit: PREVIOUS_LIMIT });
  return previousConversationSummary(msgs.map((m) => ({ author: m.author, text: m.text })));
}

export type TurnOutcome = {
  /** Última mensagem do contato tratada neste turno (para ver se chegou outra depois). */
  lastInboundId: string | null;
};

/**
 * Um turno da conversa (já com a trava): junta o bloco novo do contato, aplica as regras de envio,
 * a palavra-chave, os avisos de documento/áudio, roda o modelo e grava a execução e as respostas.
 * `lockSignal` aborta o turno se a trava se perder.
 */
export async function conversationTurn(
  deps: PipelineDeps,
  job: InboundJob,
  lockSignal?: AbortSignal,
): Promise<TurnOutcome> {
  const s = scoped(deps.db, job.workspaceId);
  const conversation = await s.conversations.get(job.conversationId);
  if (!conversation) return { lastInboundId: null };
  const inbox = await s.inboxes.get(conversation.inboxId);
  if (!inbox) return { lastInboundId: null };

  const all = await s.messages.listFor(conversation.id, { limit: HISTORY_LIMIT });
  const { history, block } = splitPending(all);
  const lastInboundId = block.at(-1)?.id ?? null;
  if (block.length === 0) return { lastInboundId };

  const loaded = await loadAttendant(s, inbox.attendantId ?? conversation.attendantId);
  if (!loaded) {
    deps.log.warn({ conversationId: conversation.id }, "conversa no bot sem atendente pronto");
    return { lastInboundId };
  }
  const timezone = await workspaceTimezone(s);
  const ctx: Ctx = { deps, s, conversation, inbox, loaded, timezone };
  const { config } = loaded;

  // 1. Regras de envio antes de responder.
  const before = await botGate(deps, s, conversation.id, config, timezone);
  if (!before.ok) {
    await skip(ctx, before.reason, null);
    return { lastInboundId };
  }

  // 2. Palavra-chave: passa para humano sem chamar o modelo.
  const blockText = block.map((m) => m.text).join("\n");
  if (keywordHandoff(blockText, config.safety.handoff.keywords)) {
    await applyHandoff(deps, s, inbox, conversation.id, HANDOFF_REASONS.keyword);
    return { lastInboundId };
  }

  // 3. Documentos e áudios não vão ao modelo.
  const notices: string[] = [];
  if (block.some((m) => m.kind === "document") && config.multimodal.documents === "acknowledge") {
    notices.push(DOCUMENT_ACK);
  }
  if (block.some((m) => m.kind === "audio")) notices.push(AUDIO_NOTICE);

  const incoming: ChatMessage[] = [];
  for (const m of block) {
    if (m.kind !== "text" && m.kind !== "image") continue;
    const images = await imagesOf(ctx, m);
    if (!m.text.trim() && !images?.length) continue;
    incoming.push({
      role: "contact",
      text: m.text,
      at: m.createdAt,
      ...(images ? { images } : {}),
    });
  }
  const welcome =
    !all.some((m) => m.direction === "out" && m.author === "bot") &&
    config.prompt.welcomeMessage?.trim()
      ? config.prompt.welcomeMessage.trim()
      : null;

  /** Boas-vindas (só na primeira vez) e avisos, antes da resposta, pela mesma saída. */
  const sendPreamble = async (marks: { withHandoff?: boolean; withClose?: boolean } = {}) => {
    for (const text of [...(welcome ? [welcome] : []), ...notices]) {
      await sendOutbound(deps, s, conversation, { author: "bot", text, ...marks });
    }
  };

  if (incoming.length === 0) {
    if (notices.length > 0) await sendPreamble();
    return { lastInboundId };
  }

  // 4. Turno do modelo.
  const principal = await buildProvider(ctx, config.model.providerId);
  if (!principal || !config.model.model) {
    await recordRun(ctx, {
      providerKind: principal?.row.kind ?? "nenhum",
      model: config.model.model ?? "nenhum",
      status: "error",
      error: HANDOFF_REASONS.noModel,
    });
    await applyHandoff(deps, s, inbox, conversation.id, HANDOFF_REASONS.noModel);
    return { lastInboundId };
  }
  const fallbackCfg = config.model.fallback;
  const fallback = fallbackCfg ? await buildProvider(ctx, fallbackCfg.providerId) : null;
  const secrets = [principal.secret, fallback?.secret ?? null];
  const redact = (text: string) =>
    secrets.reduce<string>((t, sec) => redactSecret(t, sec), text).slice(0, MAX_RUN_ERROR_CHARS);

  const turnHistory = history.flatMap((m): ChatMessage[] => {
    const role = toRole(m);
    return role && m.text.trim() ? [{ role, text: m.text, at: m.createdAt }] : [];
  });
  const summary = await previousSummary(ctx);
  const controller = deps.aborts.register(conversation.id);
  const signal = lockSignal ? AbortSignal.any([controller.signal, lockSignal]) : controller.signal;
  const started = performance.now();
  let result: TurnResult | null = null;
  let failure: string | null = null;
  try {
    let embedder: Embedder | null = null;
    if (config.knowledge.faqIds.length > 0) {
      try {
        embedder = deps.embedderFor
          ? await deps.embedderFor(s.workspaceId)
          : await workspaceEmbedder(
              {
                db: deps.db,
                keys: deps.keys,
                nodeEnv: deps.nodeEnv,
                ollamaUrl: deps.ollamaUrl,
                embeddingsFake: deps.embeddingsFake,
              },
              s.workspaceId,
            );
      } catch (err) {
        deps.log.warn(
          { errorType: err instanceof Error ? err.name : typeof err },
          "embedder do FAQ indisponível",
        );
      }
    }
    const knowledge = await prepareKnowledge(
      {
        db: deps.db,
        workspaceId: s.workspaceId,
        embedder,
        log: deps.log,
        signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
      },
      { config, incoming },
    );
    result = await runTurn({
      config,
      attendantName: loaded.attendant.name,
      provider: principal.provider,
      fallbackProvider: fallback?.provider ?? null,
      history: turnHistory,
      incoming,
      extraContext: [
        ...(summary ? [`Resumo da conversa anterior com este contato:\n${summary}`] : []),
        ...knowledge.extraContext,
      ],
      tools: knowledge.tools,
      contextTokenBudget: CONTEXT_TOKEN_BUDGET,
      signal,
      ...(deps.timing.turnSleep ? { sleep: deps.timing.turnSleep } : {}),
    });
  } catch (err) {
    failure = redact(sanitizeError(err));
    deps.log.error({ error: failure }, "turno da conversa falhou");
  } finally {
    deps.aborts.unregister(conversation.id, controller);
  }
  const durationMs = Math.round(performance.now() - started);
  const producer = (result?.usedFallback && fallback ? fallback.row : principal.row).kind;
  const runBase = { providerKind: producer, model: config.model.model, result, durationMs };

  await markNotConnected(ctx, result, principal, fallback);

  // Cancelado (pessoa assumiu ou trava perdida): nada do bot é gravado nem enviado.
  if (signal.aborted || result?.error === ABORTED_ERROR) {
    const reason =
      signal.reason instanceof Error && signal.reason.message === "trava_perdida"
        ? "trava_perdida"
        : "conversa_com_humano";
    await recordRun(ctx, {
      ...runBase,
      status: "error",
      error: ABORTED_ERROR,
      skippedReason: reason,
    });
    return { lastInboundId };
  }
  if (!result) {
    await recordRun(ctx, { ...runBase, status: "error", error: failure });
    await applyHandoff(deps, s, inbox, conversation.id, "falha_do_modelo");
    return { lastInboundId };
  }

  // 5. Regras de envio de novo, com o estado relido do banco (R-K).
  const after = await botGate(deps, s, conversation.id, config, timezone);
  if (!after.ok) {
    await skip(ctx, after.reason, {
      ...runBase,
      error: result.error != null ? redact(result.error) : null,
      skippedReason: after.reason,
    });
    return { lastInboundId };
  }
  await deps.hooks?.beforeCommit?.(conversation.id);
  const current = after.conversation ?? conversation;
  const currentInbox = after.inbox ?? inbox;

  // 6. Passagem: pedido do modelo/ferramenta, falha de ferramenta ou "não sei" seguidos.
  const unknownMessage = config.prompt.unknownAnswerMessage;
  let handoff: string | null = result.handoff?.reason ?? null;
  if (!handoff && config.safety.handoff.onToolFailure && result.steps.some((st) => st.error)) {
    handoff = HANDOFF_REASONS.toolFailure;
  }
  const streak = nextUnknownStreak(current.unknownStreak, {
    replyText: result.replyText,
    unknownAnswerMessage: unknownMessage,
    handoff: handoff !== null,
  });
  if (!handoff && unknownStreakTriggers(streak, config.safety.handoff.afterUnknownAnswers)) {
    handoff = HANDOFF_REASONS.unknown;
  }
  const closing = !handoff && result.close;
  const runError = result.error != null ? redact(result.error) : null;

  // 7. Passagem ou encerramento: troca o estado (CAS a partir de `bot`) ANTES de gravar ou
  // enfileirar qualquer coisa. Se uma pessoa assumiu no meio, nada do bot sai.
  let changed: Conversation | null = null;
  if (handoff || closing) {
    changed = handoff
      ? await claimHandoff(s, conversation.id, handoff)
      : await claimClose(s, conversation.id, "bot");
    if (!changed) {
      const latest = await s.conversations.get(conversation.id);
      const reason = latest?.state === "encerrada" ? "conversa_encerrada" : "conversa_com_humano";
      await skip(ctx, reason, { ...runBase, error: runError, skippedReason: reason });
      return { lastInboundId };
    }
  } else {
    await s.conversations.update(conversation.id, { unknownStreak: streak });
  }
  const run = await recordRun(ctx, { ...runBase, error: runError });

  // 8. Respostas: boas-vindas e avisos antes; "não sei" com passagem vira só a mensagem de passagem.
  const marks = { withHandoff: handoff !== null, withClose: closing };
  await sendPreamble(marks);
  const reply = result.replyText.trim();
  const redundant = handoff !== null && isUnknownReply(reply, unknownMessage);
  const sentReply = reply && !redundant ? reply : null;
  if (sentReply) {
    await sendOutbound(deps, s, current, {
      author: "bot",
      text: sentReply,
      agentRunId: run.id,
      ...marks,
    });
  }
  if (handoff && changed) await finishHandoff(deps, s, currentInbox, changed, handoff);
  else if (closing && changed) {
    await finishClose(deps, s, changed, config.safety.farewellMessage, sentReply);
  }
  return { lastInboundId };
}

/** Assinatura que respondeu "não conectada" fica com status de erro na tela (como no playground). */
async function markNotConnected(
  ctx: Ctx,
  result: TurnResult | null,
  principal: Built,
  fallback: Built | null,
) {
  for (const which of result?.notConnected ?? []) {
    const row = which === "primary" ? principal.row : fallback?.row;
    if (!row || !isSubscriptionKind(row.kind)) continue;
    try {
      await ctx.s.providers.update(row.id, { status: "error", lastError: NOT_CONNECTED[row.kind] });
    } catch (err) {
      ctx.deps.log.error(
        { errorType: err instanceof Error ? err.name : typeof err },
        "falha ao marcar assinatura",
      );
    }
  }
}
