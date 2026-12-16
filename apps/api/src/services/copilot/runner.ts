import {
  ASK_OWNER_TOOL,
  ASK_SECRET_TOOL,
  buildCopilotInstructions,
  type CopilotHistoryItem,
  type CopilotRuntimeTool,
  type ModelProvider,
  redactSecret,
  runCopilot,
  UNTRUSTED_FIELD,
  untrustedBlock,
} from "@botbot/agent";
import { type AssistantAttachment, type Db, scoped } from "@botbot/db";
import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import { z } from "zod";
import type { RequestCtx } from "../../plugins/session.ts";
import type { Identity } from "../bootstrap.ts";
import { createOwnerInjector, type InternalSessions } from "../copilot-tools/inject.ts";
import type { CopilotTool, CopilotToolCtx, CopilotToolResult } from "../copilot-tools/types.ts";
import type { CopilotAccess } from "./access.ts";

export type OwnerSession = { ctx: RequestCtx; identity: Identity };

export type BuiltProvider = { provider: ModelProvider; secret: string | null };

export type CopilotEmit = (
  workspaceId: string,
  frame: {
    type: "copilot.delta" | "copilot.step" | "copilot.pending" | "copilot.done";
    payload: unknown;
  },
) => void;

export type CopilotRunnerDeps = {
  app: FastifyInstance;
  db: Db;
  log: FastifyBaseLogger;
  sessions: InternalSessions;
  /** Fetch protegido das ferramentas que leem a internet (`ler_site`). */
  webFetch?: typeof fetch;
  catalog: readonly CopilotTool[];
  buildProvider(workspaceId: string, providerId: string): Promise<BuiltProvider | null>;
  emit: CopilotEmit;
  /** P8-12: ativação do Copiloto, conferida antes de cada ferramenta. */
  access: CopilotAccess;
  maxToolCalls?: number;
  timeoutMs?: number;
};

export type TurnRequest = {
  text: string;
  providerId: string;
  model: string;
  attachments: AssistantAttachment[];
};

export type AnswerRequest = {
  pendingId: string;
  kind: "confirmar" | "cancelar" | "resposta" | "segredo_ok";
  text?: string;
};

export type AnswerOutcome =
  "ok" | "busy" | "not_found" | "closed" | "invalid_kind" | "secret_missing" | "provider_invalid";

const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Chaves que nunca chegam ao modelo nem aos passos (prévia de segredo, senha, chave). */
const SENSITIVE_KEY = /secret|preview|password|senha|apikey|api_key|authorization|^token$/i;
const MAX_SUMMARY = 500;
const DEFAULT_TITLE = "Nova conversa";

/** Tira do valor as chaves sensíveis, em qualquer profundidade. */
export function stripSensitive(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSensitive);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !SENSITIVE_KEY.test(k))
        .map(([k, v]) => [k, stripSensitive(v)]),
    );
  }
  return value;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Texto do dono para o modelo: anexos entram como dados não confiáveis (P8-6). */
function ownerText(text: string, attachments: AssistantAttachment[]): string {
  const blocks = attachments.map((a) => untrustedBlock(`anexo "${a.name}"`, a.text));
  return [text, ...blocks].filter((s) => s.trim()).join("\n\n");
}

const FAILURE_TEXT: Record<string, string> = {
  error: "Não consegui falar com o modelo agora. Confira o provedor e tente de novo.",
  timeout: "O turno passou do tempo limite e foi encerrado.",
  aborted: "Parado.",
  limit: "Cheguei ao limite de ações deste turno. Peça para eu continuar, se quiser.",
};

type Running = { controller: AbortController; workspaceId: string };

/**
 * P8-16: pendência que o dono acabou de responder. No turno que retoma, a mesma chamada
 * (mesma ferramenta e mesmos argumentos) não abre outra pendência: devolve o desfecho.
 */
type Resolved = {
  kind: "confirmacao" | "pergunta" | "segredo";
  key: string;
  outcome: string;
};

/** JSON com chaves em ordem: compara argumentos sem depender da ordem dos campos. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const pendingKey = {
  confirmacao: (tool: string, args: unknown) => `confirmacao:${tool}:${canonical(args)}`,
  pergunta: (pergunta: string) => `pergunta:${pergunta.trim()}`,
  segredo: (connectorId: string, nome: string) => `segredo:${connectorId}:${nome}`,
};

const DEACTIVATED_RESULT = {
  erro: "copiloto_desativado",
  status: 401,
  mensagem: "o dono desativou o Copiloto; encerre sem fazer mais nada",
};
/** Motivo do aborto quando o dono desativa o Copiloto com um turno rodando. */
const DEACTIVATED_REASON = new Error("copiloto_desativado");
const DEACTIVATED_TEXT = "O Copiloto foi desativado; o turno foi encerrado.";

/**
 * Turnos do Copiloto (P8-9): um por conversa (`busy` em memória, por processo), Parar aborta,
 * pendências pausam o turno. Ferramentas `confirmar` nunca rodam sem a resposta do dono.
 */
export function createCopilotRunner(deps: CopilotRunnerDeps) {
  const { db } = deps;
  const running = new Map<string, Running>();
  const byName = new Map(deps.catalog.map((t) => [t.name, t]));

  const isActive = async (owner: OwnerSession) =>
    (await deps.access.status(owner.ctx.workspaceId, owner.ctx.userId)).enabled;

  const emit = (workspaceId: string, type: Parameters<CopilotEmit>[1]["type"], payload: unknown) =>
    deps.emit(workspaceId, { type, payload });

  /** Executa a ferramenta com cartão de passo; devolve o que o modelo vê. */
  async function runTool(
    owner: OwnerSession,
    toolCtx: CopilotToolCtx,
    threadId: string,
    messageId: string,
    tool: CopilotTool,
    args: unknown,
  ): Promise<Record<string, unknown>> {
    const repo = scoped(db, owner.ctx.workspaceId).copilot;
    const title = cut(tool.describeEffect?.(args as never) ?? tool.description, 200);
    const step = await repo.steps.add({
      threadId,
      messageId,
      tool: tool.name,
      title,
      status: "rodando",
    });
    const view = (s: typeof step) => ({
      id: s.id,
      tool: s.tool,
      title: s.title,
      status: s.status,
      link: s.link,
      summary: s.summary,
    });
    emit(owner.ctx.workspaceId, "copilot.step", { threadId, step: view(step) });
    let result: CopilotToolResult;
    try {
      result = await tool.run(toolCtx, args as never);
    } catch {
      result = { ok: false, erro: "falha_interna", mensagem: "a ferramenta falhou" };
    }
    const summary = cut(result.ok ? result.summary : result.mensagem, MAX_SUMMARY);
    const done = await repo.steps.update(step.id, {
      status: result.ok ? "ok" : "erro",
      ...(result.ok && result.link ? { link: result.link } : {}),
      summary,
    });
    if (done) emit(owner.ctx.workspaceId, "copilot.step", { threadId, step: view(done) });
    return result.ok
      ? {
          ok: true,
          resumo: summary,
          ...(result.link ? { link: result.link } : {}),
          ...(result.data !== undefined ? { [UNTRUSTED_FIELD]: stripSensitive(result.data) } : {}),
        }
      : { ok: false, erro: result.erro, mensagem: summary };
  }

  function runtimeTools(
    owner: OwnerSession,
    toolCtx: CopilotToolCtx,
    threadId: string,
    messageId: string,
    onDeactivated: () => void,
    onPause: (note: string) => void,
    resolved?: Resolved,
  ): CopilotRuntimeTool[] {
    const { workspaceId } = owner.ctx;
    const repo = scoped(db, workspaceId).copilot;
    /** A mesma chamada da pendência já respondida → o desfecho, sem reabrir (P8-16). */
    const alreadyAnswered = (key: string) =>
      resolved && resolved.key === key
        ? {
            status: "ja_respondida",
            mensagem: `o dono já respondeu a esta chamada; não repita. Desfecho: ${resolved.outcome}`,
          }
        : null;
    const pend = async (
      kind: "confirmacao" | "pergunta" | "segredo",
      payload: Record<string, unknown>,
      note: string,
      tool?: string,
      args?: unknown,
    ) => {
      onPause(note);
      const p = await repo.pending.add({
        threadId,
        messageId,
        kind,
        ...(tool ? { tool } : {}),
        ...(args !== undefined ? { args: args as Record<string, unknown> } : {}),
        payload,
      });
      emit(workspaceId, "copilot.pending", { threadId, pending: { id: p.id, kind, ...payload } });
    };

    const fromCatalog: CopilotRuntimeTool[] = deps.catalog.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
      execute: async (input, io) => {
        if (t.risk === "confirmar") {
          // P8-3: cria a pendência e pausa ANTES de chamar `run`.
          const again = alreadyAnswered(pendingKey.confirmacao(t.name, input));
          if (again) return again;
          const efeito = cut(t.describeEffect?.(input as never) ?? t.description, 300);
          await pend(
            "confirmacao",
            { tool: t.name, titulo: efeito },
            `Pedi a confirmação do dono para "${efeito}" (ferramenta ${t.name}) e pausei o turno.`,
            t.name,
            input,
          );
          io.pause();
          return {
            status: "aguardando_confirmacao",
            mensagem: "o dono vai confirmar ou cancelar no painel; o turno termina aqui",
          };
        }
        return runTool(owner, toolCtx, threadId, messageId, t, input);
      },
    }));

    const ask: CopilotRuntimeTool = {
      name: ASK_OWNER_TOOL,
      description:
        "Pergunta algo ao dono quando falta um dado para continuar (pausa o turno até a resposta).",
      inputSchema: z.object({
        pergunta: z.string().trim().min(1).max(2000),
        opcoes: z.array(z.string().trim().min(1).max(200)).max(6).optional(),
      }),
      execute: async (input, io) => {
        const { pergunta, opcoes } = input as { pergunta: string; opcoes?: string[] };
        const again = alreadyAnswered(pendingKey.pergunta(pergunta));
        if (again) return again;
        await pend(
          "pergunta",
          { pergunta, ...(opcoes?.length ? { opcoes } : {}) },
          `Perguntei ao dono: "${cut(pergunta, 300)}" e pausei o turno.`,
        );
        io.pause();
        return { status: "aguardando_resposta", mensagem: "pergunta mostrada ao dono" };
      },
    };

    const secret: CopilotRuntimeTool = {
      name: ASK_SECRET_TOOL,
      description:
        "Pede ao dono para preencher um segredo (chave, token, senha) de um conector, direto no painel. Você nunca vê o valor; só recebe que foi preenchido.",
      inputSchema: z.object({
        connectorId: z.string().regex(UUID),
        nome: z.string().regex(SECRET_NAME),
        rotulo: z.string().trim().min(1).max(200),
      }),
      execute: async (input, io) => {
        const { connectorId, nome, rotulo } = input as {
          connectorId: string;
          nome: string;
          rotulo: string;
        };
        const connector = await scoped(db, workspaceId).connectors.get(connectorId);
        if (!connector) return { erro: "conector_nao_encontrado", mensagem: "conector não existe" };
        const again = alreadyAnswered(pendingKey.segredo(connectorId, nome));
        if (again) return again;
        await pend(
          "segredo",
          { connectorId, nome, rotulo, conector: connector.name },
          `Pedi ao dono para preencher o segredo ${nome} do conector "${connector.name}" e pausei o turno.`,
        );
        io.pause();
        return { status: "aguardando_segredo", mensagem: "o dono vai preencher no painel" };
      },
    };

    // P8-12: desativado no meio do turno → a próxima ferramenta recusa (401) e o turno acaba.
    return [...fromCatalog, ask, secret].map((t) => ({
      ...t,
      execute: async (input, io) => {
        if (!(await isActive(owner))) {
          onDeactivated();
          return DEACTIVATED_RESULT;
        }
        return t.execute(input, io);
      },
    }));
  }

  async function history(workspaceId: string, threadId: string, skip: string) {
    const msgs = await scoped(db, workspaceId).copilot.messages.list(threadId);
    return msgs
      .filter((m) => m.id !== skip)
      .map<CopilotHistoryItem>((m) => ({
        role: m.role,
        text: m.role === "dono" ? ownerText(m.text, m.attachments) : m.text,
      }));
  }

  /** Roda um turno em segundo plano (o lugar em `running` já foi reservado). */
  async function execute(
    owner: OwnerSession,
    threadId: string,
    built: BuiltProvider,
    model: string,
    controller: AbortController,
    before?: (toolCtx: CopilotToolCtx, messageId: string) => Promise<void>,
    resolved?: Resolved,
  ) {
    const { workspaceId } = owner.ctx;
    const repo = scoped(db, workspaceId).copilot;
    const injector = createOwnerInjector(deps.app, deps.sessions, owner, threadId, {
      ...(deps.webFetch ? { webFetch: deps.webFetch } : {}),
    });
    const redact = (t: string) => redactSecret(t, built.secret);
    let status = "error";
    let toolCalls = 0;
    let deactivated = false;
    let pauseNote = "";
    const onPause = (note: string) => {
      pauseNote = note;
    };
    const onDeactivated = () => {
      deactivated = true;
      controller.abort(DEACTIVATED_REASON);
    };
    try {
      const reply = await repo.messages.add(threadId, { role: "copiloto", text: "" });
      if (before) await before(injector.ctx, reply.id);
      const result = await runCopilot({
        provider: built.provider,
        modelId: model,
        instructions: buildCopilotInstructions({
          workspaceName: owner.identity.workspace.name,
          ownerName: owner.identity.user.name,
          now: new Date(),
          timezone: owner.identity.workspace.timezone,
        }),
        history: await history(workspaceId, threadId, reply.id),
        tools: runtimeTools(
          owner,
          injector.ctx,
          threadId,
          reply.id,
          onDeactivated,
          onPause,
          resolved,
        ),
        signal: controller.signal,
        ...(deps.maxToolCalls !== undefined ? { maxToolCalls: deps.maxToolCalls } : {}),
        ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
        onText: (text) => emit(workspaceId, "copilot.delta", { threadId, text: redact(text) }),
      });
      deactivated ||= controller.signal.reason === DEACTIVATED_REASON;
      status = deactivated ? "deactivated" : result.status;
      toolCalls = result.toolCalls;
      const failure = deactivated ? DEACTIVATED_TEXT : FAILURE_TEXT[result.status];
      const notConnected = result.notConnected
        ? "A assinatura do provedor não está conectada. Conecte em Provedores e tente de novo."
        : null;
      // P8-16: a mensagem pausada nunca fica vazia; registra a chamada que abriu a pendência.
      const paused = result.status === "paused" && !deactivated ? pauseNote : "";
      const text = [redact(result.text), paused, notConnected ?? failure ?? ""]
        .filter((s) => s.trim())
        .join("\n\n");
      await repo.messages.setText(reply.id, text);
      if (deactivated || result.status === "aborted" || result.status === "timeout") {
        await repo.pending.cancelOpen(threadId);
      }
    } catch (err) {
      deps.log.error(
        { errorType: err instanceof Error ? err.name : typeof err, threadId },
        "copiloto: turno falhou",
      );
    } finally {
      injector.close();
      running.delete(threadId);
      await repo.threads.update(threadId, {}).catch(() => {});
      deps.log.info({ threadId, status, toolCalls }, "copiloto: turno encerrado");
      emit(workspaceId, "copilot.done", { threadId });
    }
  }

  /** Reserva o lugar da conversa (síncrono: duas requisições juntas não passam). */
  function reserve(threadId: string, workspaceId: string): AbortController | null {
    if (running.has(threadId)) return null;
    const controller = new AbortController();
    running.set(threadId, { controller, workspaceId });
    return controller;
  }

  return {
    busy: (threadId: string) => running.has(threadId),

    async startTurn(
      owner: OwnerSession,
      threadId: string,
      req: TurnRequest,
    ): Promise<"ok" | "busy" | "provider_invalid"> {
      const controller = reserve(threadId, owner.ctx.workspaceId);
      if (!controller) return "busy";
      const { workspaceId } = owner.ctx;
      let started = false;
      try {
        const built = await deps.buildProvider(workspaceId, req.providerId);
        if (!built) return "provider_invalid";
        const repo = scoped(db, workspaceId).copilot;
        // Mensagem nova encerra a pendência que estava aberta (o dono seguiu adiante).
        await repo.pending.cancelOpen(threadId);
        await repo.messages.add(threadId, {
          role: "dono",
          text: req.text,
          attachments: req.attachments,
        });
        const thread = await repo.threads.get(threadId);
        await repo.threads.update(threadId, {
          providerId: req.providerId,
          model: req.model,
          ...(thread?.title === DEFAULT_TITLE && req.text.trim()
            ? { title: cut(req.text.trim().replace(/\s+/g, " "), 60) }
            : {}),
        });
        started = true;
        void execute(owner, threadId, built, req.model, controller);
        return "ok";
      } finally {
        if (!started) running.delete(threadId);
      }
    },

    async answer(
      owner: OwnerSession,
      threadId: string,
      req: AnswerRequest,
    ): Promise<AnswerOutcome> {
      const { workspaceId } = owner.ctx;
      const repo = scoped(db, workspaceId).copilot;
      const controller = reserve(threadId, owner.ctx.workspaceId);
      if (!controller) return "busy";
      let started = false;
      try {
        const pending = (await repo.pending.listForThread(threadId)).find(
          (p) => p.id === req.pendingId,
        );
        if (!pending) return "not_found";
        if (pending.status !== "aberta") return "closed";
        const allowed: Record<string, AnswerRequest["kind"][]> = {
          confirmacao: ["confirmar", "cancelar"],
          pergunta: ["resposta", "cancelar"],
          segredo: ["segredo_ok", "cancelar"],
        };
        if (!allowed[pending.kind]?.includes(req.kind)) return "invalid_kind";
        if (req.kind === "resposta" && !req.text?.trim()) return "invalid_kind";
        const payload = pending.payload as Record<string, unknown>;
        if (req.kind === "segredo_ok") {
          // O segredo foi gravado direto pelo painel (PATCH do conector); aqui só a presença.
          const c = await scoped(db, workspaceId).connectors.get(String(payload.connectorId));
          if (!c || !(String(payload.nome) in c.secrets)) return "secret_missing";
        }
        const thread = await repo.threads.get(threadId);
        const built =
          thread?.providerId && thread.model
            ? await deps.buildProvider(workspaceId, thread.providerId)
            : null;
        if (!built || !thread?.model) return "provider_invalid";
        // Atômico: só quem fechar a pendência aberta segue (duplo clique não roda duas vezes).
        const closed = await repo.pending.close(
          pending.id,
          req.kind === "cancelar" ? "cancelada" : "resolvida",
        );
        if (!closed) return "closed";

        const key =
          pending.kind === "confirmacao"
            ? pendingKey.confirmacao(String(pending.tool), pending.args ?? {})
            : pending.kind === "pergunta"
              ? pendingKey.pergunta(String(payload.pergunta ?? ""))
              : pendingKey.segredo(String(payload.connectorId), String(payload.nome));
        const outcome =
          req.kind === "confirmar"
            ? "o dono confirmou e a ação já rodou; veja a nota de sistema com o resultado"
            : req.kind === "cancelar"
              ? "o dono cancelou; nada foi feito"
              : req.kind === "resposta"
                ? "o dono respondeu; a resposta está na mensagem dele"
                : "o dono preencheu o segredo";
        const resolved: Resolved = { kind: pending.kind, key, outcome };

        let before: ((toolCtx: CopilotToolCtx, messageId: string) => Promise<void>) | undefined;
        if (req.kind === "confirmar") {
          const tool = pending.tool ? byName.get(pending.tool) : undefined;
          before = async (toolCtx, messageId) => {
            let note: string;
            if (!(await isActive(owner))) {
              note = "O Copiloto foi desativado antes da ação confirmada; nada foi feito.";
            } else if (!tool) {
              note = "A ação confirmada não está mais disponível; nada foi feito.";
            } else {
              const parsed = tool.inputSchema.safeParse(pending.args);
              const out = parsed.success
                ? await runTool(owner, toolCtx, threadId, messageId, tool, parsed.data)
                : { ok: false, erro: "argumentos_invalidos" };
              note = `O dono confirmou "${String(payload.titulo ?? tool.name)}". Resultado: ${JSON.stringify(out)}`;
            }
            await repo.messages.add(threadId, { role: "sistema", text: note });
          };
        } else if (req.kind === "cancelar") {
          const what =
            pending.kind === "confirmacao"
              ? `a ação "${String(payload.titulo ?? pending.tool)}". Nada foi feito; não tente por outro caminho`
              : pending.kind === "pergunta"
                ? "a pergunta"
                : `o preenchimento do segredo ${String(payload.nome)}`;
          await repo.messages.add(threadId, { role: "sistema", text: `O dono cancelou ${what}.` });
        } else if (req.kind === "resposta") {
          await repo.messages.add(threadId, { role: "dono", text: req.text?.trim() ?? "" });
        } else {
          await repo.messages.add(threadId, {
            role: "sistema",
            text: `O dono preencheu o segredo ${String(payload.nome)} do conector ${String(payload.connectorId)}.`,
          });
        }
        started = true;
        void execute(owner, threadId, built, thread.model, controller, before, resolved);
        return "ok";
      } finally {
        if (!started) running.delete(threadId);
      }
    },

    /** Parar: aborta o turno e cancela a pendência aberta. */
    async stop(workspaceId: string, threadId: string) {
      running.get(threadId)?.controller.abort();
      const cancelled = await scoped(db, workspaceId).copilot.pending.cancelOpen(threadId);
      if (!running.has(threadId) && cancelled.length > 0)
        emit(workspaceId, "copilot.done", { threadId });
    },

    /** Desativação (P8-12): aborta os turnos do workspace e cancela as pendências abertas. */
    async stopWorkspace(workspaceId: string) {
      for (const r of running.values()) {
        if (r.workspaceId === workspaceId) r.controller.abort(DEACTIVATED_REASON);
      }
    },

    /** Encerramento do servidor: aborta tudo. */
    shutdown() {
      for (const r of running.values()) r.controller.abort();
    },

    /** Espera os turnos em curso terminarem (testes). */
    async idle(timeoutMs = 5_000) {
      const end = Date.now() + timeoutMs;
      while (running.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
    },
  };
}

export type CopilotRunner = ReturnType<typeof createCopilotRunner>;
