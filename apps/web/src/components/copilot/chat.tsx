"use client";

import { cn } from "cn";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  FiArrowUp as ArrowUp,
  FiAlertCircle as CircleAlert,
  FiRotateCcw as RotateCcw,
  FiStar as Sparkles,
  FiSquare as Square,
  FiTrash2 as Trash2,
  FiAlertTriangle as TriangleAlert,
} from "react-icons/fi";
import { useRealtimeEvent, useRealtimeReconnect } from "@/components/realtime";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import {
  applyLiveEvent,
  type CopilotMessage,
  type CopilotPending,
  copilotApi,
  copilotErrorMessage,
  defaultProviderId,
  EMPTY_LIVE,
  isCopilotEvent,
  type LiveTurn,
  MAX_TEXT,
  openPending,
  sendTurn,
  type ThreadDetail,
} from "@/lib/copilot";
import type { Provider } from "@/lib/providers";
import { AttachButton, AttachmentChips } from "./attach-button";
import { ConfirmCard } from "./confirm-card";
import { type CopilotModel, ProviderPicker } from "./provider-picker";
import { QuestionCard } from "./question-card";
import { SecretCard } from "./secret-card";
import { StepCard } from "./step-card";

const SUGGESTIONS = [
  "Crie um atendente de pizzaria",
  "Transforme o PDF anexado em uma FAQ",
  "Crie uma caixa de entrada para o site",
];

type AnswerKind = "confirmar" | "cancelar" | "resposta" | "segredo_ok";

function CopilotAvatar() {
  return (
    <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-info-soft text-primary">
      <Sparkles className="size-4" aria-hidden="true" />
    </span>
  );
}

function OwnerBubble({ message }: { message: CopilotMessage }) {
  return (
    <li className="flex flex-col items-end gap-1.5 pl-10">
      <AttachmentChips items={message.attachments} align="end" />
      {message.text ? (
        <p className="max-w-[min(36rem,100%)] rounded-[20px] rounded-br-[6px] bg-primary px-3.5 py-2 text-body leading-snug break-words whitespace-pre-wrap text-primary-foreground">
          {message.text}
        </p>
      ) : null}
    </li>
  );
}

const CLOSED_LABEL: Record<CopilotPending["kind"], Record<"resolvida" | "cancelada", string>> = {
  confirmacao: { resolvida: "Você confirmou", cancelada: "Ação cancelada" },
  pergunta: { resolvida: "Você respondeu", cancelada: "Pergunta sem resposta" },
  segredo: { resolvida: "Segredo preenchido", cancelada: "Segredo não preenchido" },
};

function pendingSubject(p: CopilotPending): string {
  if (p.kind === "confirmacao") return p.titulo;
  if (p.kind === "pergunta") return p.pergunta;
  return p.rotulo;
}

/** Resposta do Copiloto: texto, cartões de ação e o pedido ao dono (aberto ou já fechado). */
function CopilotBubble({
  text,
  steps,
  pending,
  interactive,
  busy,
  working,
  onAnswer,
}: {
  text: string;
  steps: CopilotMessage["steps"];
  pending: CopilotPending | null;
  interactive: boolean;
  busy: boolean;
  working: boolean;
  onAnswer: (pending: CopilotPending, kind: AnswerKind, text?: string) => Promise<void>;
}) {
  return (
    <li className="flex items-start gap-2 pr-6 md:pr-10">
      <CopilotAvatar />
      <div className="min-w-0 flex-1 space-y-2">
        {steps.length > 0 ? (
          <ul aria-label="Ações do Copiloto" className="space-y-1.5">
            {steps.map((s) => (
              <StepCard key={s.id} step={s} />
            ))}
          </ul>
        ) : null}
        {text ? (
          <p className="w-fit max-w-[min(36rem,100%)] rounded-[20px] rounded-bl-[6px] bg-bubble-in px-3.5 py-2 text-body leading-snug break-words whitespace-pre-wrap">
            {text}
          </p>
        ) : null}
        {pending && interactive && pending.status === "aberta" ? (
          pending.kind === "confirmacao" ? (
            <ConfirmCard pending={pending} busy={busy} onAnswer={(k) => onAnswer(pending, k)} />
          ) : pending.kind === "pergunta" ? (
            <QuestionCard
              pending={pending}
              busy={busy}
              onAnswer={(k, t) => onAnswer(pending, k, t)}
            />
          ) : (
            <SecretCard pending={pending} busy={busy} onAnswer={(k) => onAnswer(pending, k)} />
          )
        ) : pending && pending.status !== "aberta" ? (
          <p className="text-footnote text-muted-foreground">
            {CLOSED_LABEL[pending.kind][pending.status]}: {pendingSubject(pending)}
          </p>
        ) : null}
        {working ? (
          <span
            role="status"
            aria-label="Copiloto trabalhando"
            className="flex h-9 w-fit items-center gap-1 rounded-[20px] rounded-bl-[6px] bg-bubble-in px-3.5"
          >
            {[0, 150, 300].map((delay) => (
              <span
                key={delay}
                className="size-2 animate-pulse rounded-full bg-muted-foreground/60"
                style={{ animationDelay: `${delay}ms` }}
              />
            ))}
          </span>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Conversa com o Copiloto. O histórico vem do GET; o turno em curso chega pelo tempo real
 * (`copilot.delta/step/pending`) e, no `copilot.done`, a conversa é relida do servidor.
 */
export function CopilotChat({
  threadId,
  providers,
  onThreadCreated,
  onTurnDone,
  onDeleted,
  onDeactivated,
}: {
  threadId: string | null;
  /** Provedores utilizáveis (assinatura conectada primeiro). */
  providers: Provider[];
  onThreadCreated: (id: string) => void;
  onTurnDone: () => void;
  onDeleted: () => void;
  onDeactivated: () => void;
}) {
  const [detail, setDetail] = useState<ThreadDetail | null>(null);
  const [loadState, setLoadState] = useState<"idle" | "loading" | "error">("idle");
  const [live, setLive] = useState<LiveTurn>(EMPTY_LIVE);
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [model, setModel] = useState<CopilotModel>({
    providerId: defaultProviderId(providers, null),
    model: "",
  });
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const currentId = useRef(threadId);
  currentId.current = threadId;

  const reload = useCallback(
    async (id: string, opts: { quiet?: boolean } = {}) => {
      if (!opts.quiet) setLoadState("loading");
      try {
        const d = await copilotApi.thread(id);
        if (currentId.current !== id) return;
        setDetail(d);
        setLive(EMPTY_LIVE);
        setRunning(d.thread.running === true);
        setLoadState("idle");
      } catch (err) {
        if (currentId.current !== id) return;
        if (err instanceof ApiError && err.code === "copiloto_desativado") onDeactivated();
        setLoadState("error");
      }
    },
    [onDeactivated],
  );

  // Trocar de conversa: lê a nova (a que acabou de ser criada aqui já está na tela).
  // biome-ignore lint/correctness/useExhaustiveDependencies: só quando a conversa muda.
  useEffect(() => {
    setError(null);
    setStopping(false);
    if (!threadId) {
      setDetail(null);
      setLive(EMPTY_LIVE);
      setRunning(false);
      setLoadState("idle");
      return;
    }
    if (detail?.thread.id === threadId) return;
    setDetail(null);
    setLive(EMPTY_LIVE);
    setRunning(false);
    void reload(threadId);
  }, [threadId]);

  // A conversa lembra o provedor e o modelo do último turno.
  const savedThread = detail?.thread.id ?? null;
  const savedProvider = detail?.thread.providerId ?? null;
  const savedModelId = detail?.thread.model ?? null;
  useEffect(() => {
    // Conversa sem turno ainda: fica o que já está escolhido.
    if (!savedThread || !savedProvider) return;
    const providerId = defaultProviderId(providers, savedProvider);
    const savedModel = providerId === savedProvider && savedModelId ? savedModelId : "";
    setModel((cur) =>
      cur.providerId === providerId && (cur.model === savedModel || !savedModel)
        ? cur
        : { providerId, model: savedModel },
    );
  }, [savedThread, savedProvider, savedModelId, providers]);

  useRealtimeEvent((event) => {
    const id = currentId.current;
    if (!id || !isCopilotEvent(event) || event.payload.threadId !== id) return;
    if (event.type === "copilot.done") {
      setStopping(false);
      void reload(id, { quiet: true }).then(() => {
        if (currentId.current === id) setRunning(false);
      });
      onTurnDone();
      return;
    }
    setRunning(true);
    setLive((l) => applyLiveEvent(l, id, event));
  });

  useRealtimeReconnect(() => {
    if (currentId.current) void reload(currentId.current, { quiet: true });
  });

  // A conversa acompanha a mensagem mais nova.
  // biome-ignore lint/correctness/useExhaustiveDependencies: rola quando a conversa muda.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [detail, live, running]);

  const messages = detail?.messages ?? [];
  const pendingOpen = openPending(messages, live);
  const busy = running || sending;
  const noProvider = providers.length === 0;
  const canSend =
    !busy &&
    !noProvider &&
    !!model.providerId &&
    !!model.model &&
    (text.trim() !== "" || files.length > 0);

  async function send() {
    if (!canSend) return;
    const body = text.trim();
    const sentFiles = files;
    const optimistic: CopilotMessage = {
      id: `local-${Date.now()}`,
      role: "dono",
      text: body,
      createdAt: new Date().toISOString(),
      attachments: sentFiles.map((f) => ({
        name: f.name,
        mediaType: f.type,
        size: f.size,
        chars: 0,
      })),
      steps: [],
      pending: null,
    };
    setSending(true);
    setError(null);
    let id = threadId;
    try {
      if (!id) {
        const { thread } = await copilotApi.createThread();
        id = thread.id;
        currentId.current = id;
        setDetail({ thread: { ...thread, running: false }, messages: [] });
        onThreadCreated(id);
      }
      setDetail((d) => (d ? { ...d, messages: [...d.messages, optimistic] } : d));
      setLive(EMPTY_LIVE);
      setRunning(true);
      setText("");
      setFiles([]);
      await sendTurn(id, {
        text: body,
        providerId: model.providerId,
        model: model.model,
        files: sentFiles,
      });
    } catch (err) {
      setRunning(false);
      setDetail((d) =>
        d ? { ...d, messages: d.messages.filter((m) => m.id !== optimistic.id) } : d,
      );
      setText(body);
      setFiles(sentFiles);
      setError(copilotErrorMessage(err));
      if (err instanceof ApiError && err.code === "copiloto_desativado") onDeactivated();
      if (err instanceof ApiError && err.code === "copiloto_ocupado" && id) {
        void reload(id, { quiet: true });
      }
    } finally {
      setSending(false);
    }
  }

  async function answer(pending: CopilotPending, kind: AnswerKind, answerText?: string) {
    if (!threadId) return;
    setAnswering(true);
    setError(null);
    try {
      await copilotApi.answer(threadId, {
        pendingId: pending.id,
        kind,
        ...(answerText !== undefined ? { text: answerText } : {}),
      });
      const status = kind === "cancelar" ? "cancelada" : "resolvida";
      const close = (p: CopilotPending | null) =>
        p && p.id === pending.id ? { ...p, status: status as "resolvida" | "cancelada" } : p;
      setLive((l) => ({ ...l, pending: close(l.pending) }));
      setDetail((d) =>
        d ? { ...d, messages: d.messages.map((m) => ({ ...m, pending: close(m.pending) })) } : d,
      );
      if (kind === "resposta" && answerText) {
        // A resposta vira mensagem do dono no histórico (o GET do fim do turno confirma).
        setDetail((d) =>
          d
            ? {
                ...d,
                messages: [
                  ...d.messages,
                  {
                    id: `local-${Date.now()}`,
                    role: "dono",
                    text: answerText,
                    createdAt: new Date().toISOString(),
                    attachments: [],
                    steps: [],
                    pending: null,
                  },
                ],
              }
            : d,
        );
      }
      setRunning(true);
    } catch (err) {
      setError(copilotErrorMessage(err));
      if (err instanceof ApiError && err.code === "copiloto_desativado") onDeactivated();
      void reload(threadId, { quiet: true });
    } finally {
      setAnswering(false);
    }
  }

  async function stop() {
    if (!threadId) return;
    setStopping(true);
    try {
      await copilotApi.stop(threadId);
    } catch (err) {
      setStopping(false);
      setError(copilotErrorMessage(err));
    }
  }

  async function remove() {
    if (!threadId) return;
    setDeleteBusy(true);
    try {
      await copilotApi.removeThread(threadId);
      setDeleting(false);
      onDeleted();
    } catch (err) {
      setError(copilotErrorMessage(err));
      setDeleting(false);
    } finally {
      setDeleteBusy(false);
    }
  }

  // Passos do turno em curso que o GET já trouxe não aparecem duas vezes.
  const known = new Set(messages.flatMap((m) => m.steps.map((s) => s.id)));
  const liveSteps = live.steps.filter((s) => !known.has(s.id));
  const showLive = running || live.text !== "" || liveSteps.length > 0 || live.pending !== null;
  const lastIndex = messages.length - 1;
  const empty = messages.length === 0 && !showLive;

  return (
    <section
      aria-label="Chat do Copiloto"
      className="relative flex h-[calc(100dvh-22rem)] min-h-[28rem] flex-col overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow) md:h-[calc(100dvh-17rem)]"
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border/70 px-3 py-2.5">
        {noProvider ? null : (
          <ProviderPicker providers={providers} value={model} onChange={setModel} disabled={busy} />
        )}
        {threadId ? (
          <Button
            variant="ghost"
            size="icon-sm"
            className="ml-auto"
            aria-label="Apagar conversa"
            title="Apagar conversa"
            onClick={() => setDeleting(true)}
          >
            <Trash2 className="size-4" />
          </Button>
        ) : null}
      </div>

      <div
        ref={logRef}
        role="log"
        aria-label="Conversa com o Copiloto"
        aria-live="polite"
        aria-busy={loadState === "loading"}
        className="flex-1 overflow-y-auto px-4 pt-5 pb-36"
      >
        {loadState === "loading" ? (
          <div className="space-y-3" role="status" aria-label="Carregando conversa">
            <Skeleton className="ml-auto h-9 w-2/5 rounded-[20px]" />
            <Skeleton className="h-16 w-3/5 rounded-[20px]" />
            <Skeleton className="ml-auto h-9 w-1/3 rounded-[20px]" />
          </div>
        ) : loadState === "error" ? (
          <div
            role="alert"
            className="flex h-full flex-col items-center justify-center gap-3 text-center"
          >
            <CircleAlert className="size-8 text-destructive" aria-hidden="true" />
            <p className="text-body">Não deu para abrir esta conversa.</p>
            <Button variant="secondary" size="sm" onClick={() => threadId && void reload(threadId)}>
              <RotateCcw data-icon="inline-start" />
              Tentar de novo
            </Button>
          </div>
        ) : empty ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-center">
            <span className="flex size-16 items-center justify-center rounded-[18px] bg-info-soft text-primary">
              <Sparkles className="size-8" />
            </span>
            <div className="space-y-1">
              <p className="text-title font-semibold tracking-tight">O que vamos montar hoje?</p>
              <p className="max-w-sm text-body text-muted-foreground">
                Peça em palavras simples. Ele cria, ajusta e mostra cada passo aqui.
              </p>
            </div>
            <div className="flex max-w-md flex-wrap justify-center gap-2">
              {SUGGESTIONS.map((s) => (
                <Button
                  key={s}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setText(s);
                    inputRef.current?.focus();
                  }}
                >
                  {s}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="flex flex-col gap-3">
            {messages.map((m, i) =>
              m.role === "dono" ? (
                <OwnerBubble key={m.id} message={m} />
              ) : m.text || m.steps.length > 0 || m.pending ? (
                <CopilotBubble
                  key={m.id}
                  text={m.text}
                  steps={m.steps}
                  pending={m.pending}
                  interactive={i === lastIndex && !showLive && m.pending?.id === pendingOpen?.id}
                  busy={answering || running}
                  working={false}
                  onAnswer={answer}
                />
              ) : null,
            )}
            {showLive ? (
              <CopilotBubble
                text={live.text}
                steps={liveSteps}
                pending={live.pending}
                interactive={live.pending?.id === pendingOpen?.id}
                busy={answering}
                working={running && live.pending?.status !== "aberta"}
                onAnswer={answer}
              />
            ) : null}
          </ul>
        )}

        {error ? (
          <div
            role="alert"
            className="mx-auto mt-4 flex max-w-md items-start gap-3 rounded-(--radius-row) bg-destructive-soft p-3.5 text-body"
          >
            <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span className="min-w-0 flex-1 text-destructive-strong">{error}</span>
          </div>
        ) : null}
      </div>

      {/* Campo de mensagem: cápsula de vidro flutuando sobre a conversa. */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3">
        {noProvider ? (
          <div
            role="alert"
            className="pointer-events-auto mb-2 flex items-start gap-3 rounded-(--radius-row) bg-atencao-soft p-3.5 text-body"
          >
            <TriangleAlert className="mt-0.5 size-5 shrink-0 text-atencao" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-2">
              <p>
                Nenhum provedor de IA conectado. Conecte sua conta do Claude ou do ChatGPT (ou uma
                chave de API) para conversar com o Copiloto.
              </p>
              <Link href="/configuracoes/provedores" className={buttonVariants({ size: "sm" })}>
                Conectar provedor
              </Link>
            </div>
          </div>
        ) : null}
        {files.length > 0 ? (
          <div className="pointer-events-auto mb-2 px-1">
            <AttachmentChips
              items={files}
              onRemove={(i) => setFiles((fs) => fs.filter((_, j) => j !== i))}
            />
          </div>
        ) : null}
        <form
          className="glass pointer-events-auto flex items-end gap-1.5 rounded-[24px] p-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <AttachButton files={files} onChange={setFiles} disabled={busy || noProvider} />
          <textarea
            ref={inputRef}
            aria-label="Mensagem para o Copiloto"
            maxLength={MAX_TEXT}
            rows={1}
            placeholder={pendingOpen ? "Ou mande outro pedido" : "Peça algo ao Copiloto"}
            value={text}
            disabled={noProvider}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            className="field-sizing-content max-h-36 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[17px] leading-snug outline-none placeholder:text-muted-foreground md:text-[15px]"
          />
          {running && !(live.pending?.status === "aberta") ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="shrink-0"
              disabled={stopping}
              onClick={stop}
            >
              <Square className="size-3 fill-current" data-icon="inline-start" />
              {stopping ? "Parando…" : "Parar"}
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon-sm"
              aria-label="Enviar"
              className={cn("shrink-0", !canSend && "shadow-none")}
              disabled={!canSend}
            >
              <ArrowUp className="size-4.5" strokeWidth={2.6} />
            </Button>
          )}
        </form>
      </div>

      <Dialog open={deleting} onOpenChange={(open) => !open && setDeleting(false)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Apagar esta conversa?</DialogTitle>
            <DialogDescription>
              Só o histórico some. O que o Copiloto já criou no Botbot continua lá.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button variant="destructive" disabled={deleteBusy} onClick={remove}>
              {deleteBusy ? "Apagando…" : "Apagar"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
