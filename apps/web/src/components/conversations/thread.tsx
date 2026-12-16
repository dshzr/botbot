"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  FiCpu as Bot,
  FiChevronLeft as ChevronLeft,
  FiAlertCircle as CircleAlert,
  FiUser as CircleUserRound,
  FiUserCheck as Hand,
  FiSlash as MessageSquareOff,
} from "react-icons/fi";
import { toast } from "sonner";
import { useRealtimeEvent, useRealtimeReconnect } from "@/components/realtime";
import { useTimeZone } from "@/components/time-zone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { apiFetch } from "@/lib/api";
import {
  type Contact,
  type Conversation,
  type ConversationDetail,
  type ConversationState,
  contactName,
  conversationError,
  handoffLabel,
  type Message,
  prependMessages,
  type QuickReply,
  STATE_LABEL,
  toMessage,
  upsertMessage,
} from "@/lib/conversations";
import { CHANNEL_LABEL } from "@/lib/inboxes";
import { Composer, type Outgoing } from "./composer";
import { ContactSheet } from "./contact-sheet";
import { FailedBubble, type FailedSend, MessageBubble } from "./message-bubble";

type Load = { status: "loading" } | { status: "error"; message: string } | { status: "ready" };

const STATE_BADGE: Record<ConversationState, "default" | "atencao" | "secondary"> = {
  bot: "default",
  humano: "atencao",
  encerrada: "secondary",
};

/**
 * Conversa aberta: cabeçalho com as ações (assumir, devolver ao bot, encerrar, ficha), mensagens
 * (com "anteriores" e os passos do bot) e o campo de envio. Mensagens e estado chegam pelo tempo
 * real; numa reconexão, recarrega tudo.
 */
export function Thread({
  conversationId,
  quickReplies,
  onBack,
  onChanged,
}: {
  conversationId: string;
  quickReplies: readonly QuickReply[];
  onBack: () => void;
  /** Algo mudou nesta conversa (estado, contato, mensagem): a lista recarrega. */
  onChanged: () => void;
}) {
  const timeZone = useTimeZone();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [failed, setFailed] = useState<FailedSend[]>([]);
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(new Set());
  const [mediaNames, setMediaNames] = useState<Record<string, string>>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [farewell, setFarewell] = useState<string | null | undefined>(undefined);
  const [acting, setActing] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const current = useRef(conversationId);
  current.current = conversationId;

  const reload = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setLoad({ status: "loading" });
    try {
      const d = await apiFetch<ConversationDetail>(`/api/conversations/${id}`);
      if (current.current !== id) return;
      setDetail(d);
      setMessages(d.messages);
      setHasMore(d.hasMore);
      setLoad({ status: "ready" });
      stickToBottom.current = true;
    } catch (err) {
      if (current.current !== id) return;
      if (!quiet) setLoad({ status: "error", message: conversationError(err) });
    }
  }, []);

  useEffect(() => {
    setDetail(null);
    setMessages([]);
    setFailed([]);
    setSheetOpen(false);
    setConfirmClose(false);
    void reload(conversationId);
  }, [conversationId, reload]);

  useRealtimeReconnect(() => void reload(conversationId, true));

  useRealtimeEvent((event) => {
    if (event.type === "message.created" || event.type === "message.updated") {
      if (event.payload.conversationId !== conversationId) return;
      const m = toMessage(event.payload.message);
      if (m) setMessages((list) => upsertMessage(list, m));
      return;
    }
    if (event.type === "conversation.updated") {
      const c = event.payload.conversation as unknown as Conversation;
      if (c.id === conversationId)
        setDetail((d) => (d ? { ...d, conversation: { ...d.conversation, ...c } } : d));
      return;
    }
    if (event.type === "conversation.state" && event.payload.conversationId === conversationId) {
      const state = event.payload.state as ConversationState;
      setDetail((d) => (d ? { ...d, conversation: { ...d.conversation, state } } : d));
    }
  });

  // Rola para o fim quando chega mensagem e a pessoa já estava no fim.
  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stickToBottom.current && (messages.length > 0 || failed.length > 0))
      el.scrollTop = el.scrollHeight;
  }, [messages, failed]);

  function setConversation(c: Conversation) {
    setDetail((d) => (d ? { ...d, conversation: { ...d.conversation, ...c } } : d));
    onChanged();
  }

  async function act(name: "assume" | "return-to-bot" | "close") {
    setActing(name);
    try {
      setConversation(
        await apiFetch<Conversation>(`/api/conversations/${conversationId}/${name}`, {
          method: "POST",
          body: {},
        }),
      );
      if (name === "close") setConfirmClose(false);
    } catch (err) {
      toast.error(conversationError(err));
    } finally {
      setActing(null);
    }
  }

  async function openClose() {
    setConfirmClose(true);
    setFarewell(undefined);
    const attendantId = detail?.conversation.attendantId ?? detail?.inbox?.attendantId;
    if (!attendantId) {
      setFarewell(null);
      return;
    }
    try {
      const a = await apiFetch<{ config: { safety?: { farewellMessage?: string | null } } }>(
        `/api/attendants/${attendantId}`,
      );
      setFarewell(a.config.safety?.farewellMessage?.trim() || null);
    } catch {
      setFarewell(null);
    }
  }

  async function post(out: Outgoing, localId: string) {
    try {
      const m = await apiFetch<Message>(`/api/conversations/${conversationId}/messages`, {
        method: "POST",
        body: {
          ...(out.text ? { text: out.text } : {}),
          ...(out.mediaId ? { mediaId: out.mediaId } : {}),
        },
      });
      if (current.current !== conversationId) return;
      if (out.mediaId && out.mediaName) {
        const { mediaId, mediaName } = out;
        setMediaNames((n) => ({ ...n, [mediaId]: mediaName }));
      }
      setFailed((f) => f.filter((x) => x.localId !== localId));
      setMessages((list) => upsertMessage(list, m));
      // Enviar numa conversa com o bot assume a conversa (a API muda o estado).
      setDetail((d) =>
        d && d.conversation.state === "bot"
          ? { ...d, conversation: { ...d.conversation, state: "humano" } }
          : d,
      );
      onChanged();
    } catch (err) {
      // A pessoa já abriu outra conversa: a falha não pode aparecer nela.
      if (current.current !== conversationId) return;
      const error = conversationError(err);
      setFailed((f) => {
        const existing = f.find((x) => x.localId === localId);
        if (existing)
          return f.map((x) => (x.localId === localId ? { ...x, error, retrying: false } : x));
        return [
          ...f,
          {
            localId,
            text: out.text,
            mediaId: out.mediaId,
            mediaName: out.mediaName,
            error,
            retrying: false,
          },
        ];
      });
    }
  }

  function send(out: Outgoing) {
    stickToBottom.current = true;
    void post(out, crypto.randomUUID());
  }

  function retryFailed(item: FailedSend) {
    setFailed((f) => f.map((x) => (x.localId === item.localId ? { ...x, retrying: true } : x)));
    void post(item, item.localId);
  }

  async function retryMessage(message: Message) {
    setRetrying((s) => new Set(s).add(message.id));
    try {
      const m = await apiFetch<Message>(
        `/api/conversations/${conversationId}/messages/${message.id}/retry`,
        { method: "POST", body: {} },
      );
      setMessages((list) => upsertMessage(list, m));
    } catch (err) {
      toast.error(conversationError(err));
    } finally {
      setRetrying((s) => {
        const next = new Set(s);
        next.delete(message.id);
        return next;
      });
    }
  }

  async function loadOlder() {
    const first = messages[0];
    if (!first) return;
    setLoadingOlder(true);
    const el = logRef.current;
    const before = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const d = await apiFetch<ConversationDetail>(
        `/api/conversations/${conversationId}?before=${first.id}`,
      );
      stickToBottom.current = false;
      setMessages((list) => prependMessages(list, d.messages));
      setHasMore(d.hasMore);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - before;
      });
    } catch (err) {
      toast.error(conversationError(err));
    } finally {
      setLoadingOlder(false);
    }
  }

  function onContactSaved(contact: Contact) {
    setDetail((d) => (d ? { ...d, contact } : d));
    onChanged();
  }

  const conversation = detail?.conversation;
  const state = conversation?.state;
  const name = contactName(detail?.contact);
  const reason = state === "humano" ? handoffLabel(conversation?.handoffReason ?? null) : null;

  return (
    <section aria-label="Conversa aberta" className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/70 px-3 py-2.5 md:px-4">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Voltar para a lista"
          className="-ml-1 md:hidden"
          onClick={onBack}
        >
          <ChevronLeft className="size-5" />
        </Button>
        <div className="min-w-0 flex-1">
          {detail ? (
            <>
              <h2 className="truncate text-headline font-semibold">{name}</h2>
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-footnote text-muted-foreground">
                <span className="truncate">
                  {detail.inbox
                    ? `${detail.inbox.title} · ${CHANNEL_LABEL[detail.inbox.channel]}`
                    : "Caixa removida"}
                </span>
                {state ? (
                  <Badge variant={STATE_BADGE[state]} className="h-5 px-2 text-[11px]">
                    {STATE_LABEL[state]}
                  </Badge>
                ) : null}
                {reason ? <span className="text-atencao-strong">{reason}</span> : null}
              </p>
            </>
          ) : (
            <Skeleton className="h-5 w-40" />
          )}
        </div>
        {detail ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {state === "bot" ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={acting !== null}
                onClick={() => void act("assume")}
              >
                <Hand data-icon="inline-start" />
                Assumir
              </Button>
            ) : null}
            {state === "humano" ? (
              <Button
                size="sm"
                variant="secondary"
                disabled={acting !== null}
                onClick={() => void act("return-to-bot")}
              >
                <Bot data-icon="inline-start" />
                Devolver ao bot
              </Button>
            ) : null}
            {state && state !== "encerrada" ? (
              <Button
                size="sm"
                variant="ghost"
                className="text-destructive hover:bg-destructive-soft"
                disabled={acting !== null}
                onClick={() => void openClose()}
              >
                <MessageSquareOff data-icon="inline-start" />
                Encerrar
              </Button>
            ) : null}
            {detail.contact ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label="Ficha do contato"
                title="Ficha do contato"
                onClick={() => setSheetOpen(true)}
              >
                <CircleUserRound className="size-5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div
        ref={logRef}
        role="log"
        aria-label="Mensagens"
        aria-live="polite"
        aria-busy={load.status === "loading"}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-5"
      >
        {load.status === "loading" ? (
          <div className="space-y-3">
            <span className="sr-only">Carregando mensagens…</span>
            <Skeleton className="h-10 w-1/2 rounded-[20px]" />
            <Skeleton className="ml-auto h-14 w-2/3 rounded-[20px]" />
            <Skeleton className="h-10 w-2/5 rounded-[20px]" />
          </div>
        ) : load.status === "error" ? (
          <div role="alert" className="flex flex-col items-center gap-3 py-12 text-center">
            <CircleAlert className="size-8 text-destructive" aria-hidden="true" />
            <p className="text-body">{load.message}</p>
            <Button variant="secondary" size="sm" onClick={() => void reload(conversationId)}>
              Tentar de novo
            </Button>
          </div>
        ) : (
          <>
            {hasMore ? (
              <div className="mb-3 flex justify-center">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={loadingOlder}
                  onClick={() => void loadOlder()}
                >
                  {loadingOlder ? "Carregando…" : "Carregar mensagens anteriores"}
                </Button>
              </div>
            ) : null}
            {messages.length === 0 && failed.length === 0 ? (
              <p className="py-12 text-center text-body text-muted-foreground">
                Nenhuma mensagem ainda.
              </p>
            ) : (
              <ul className="flex flex-col gap-3">
                {messages.map((m) => (
                  <MessageBubble
                    key={m.id}
                    message={m}
                    timeZone={timeZone}
                    mediaName={m.mediaId ? (mediaNames[m.mediaId] ?? null) : null}
                    retrying={retrying.has(m.id)}
                    onRetry={(msg) => void retryMessage(msg)}
                  />
                ))}
                {failed.map((f) => (
                  <FailedBubble
                    key={f.localId}
                    item={f}
                    onRetry={() => retryFailed(f)}
                    onDiscard={() =>
                      setFailed((list) => list.filter((x) => x.localId !== f.localId))
                    }
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {detail && state ? (
        <Composer
          key={conversationId}
          state={state}
          contactName={detail.contact?.name ?? null}
          quickReplies={quickReplies}
          onSend={send}
        />
      ) : null}

      {detail?.contact ? (
        <ContactSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          contact={detail.contact}
          channel={detail.inbox?.channel ?? null}
          onSaved={onContactSaved}
        />
      ) : null}

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Encerrar a conversa?</DialogTitle>
            <DialogDescription>
              {farewell === undefined
                ? "Carregando a mensagem de despedida…"
                : farewell
                  ? `${name} recebe a despedida do atendente: “${farewell}”`
                  : "A conversa termina sem mensagem de despedida."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button
              variant="destructive"
              disabled={acting !== null || farewell === undefined}
              onClick={() => void act("close")}
            >
              {acting === "close" ? "Encerrando…" : "Encerrar conversa"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
