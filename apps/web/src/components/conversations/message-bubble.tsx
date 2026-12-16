"use client";

import {
  FiAlertCircle as CircleAlert,
  FiFileText as FileText,
  FiRotateCcw as RotateCcw,
  FiX as X,
} from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/attendants";
import { AUTHOR_LABEL, type Message } from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { BotSteps } from "./bot-steps";

/** Envio que falhou antes de chegar à API (rede ou erro do servidor): fica só na tela. */
export type FailedSend = {
  localId: string;
  text: string;
  mediaId: string | null;
  mediaName: string | null;
  error: string;
  retrying: boolean;
};

function Media({ message, name }: { message: Message; name: string | null }) {
  if (!message.mediaId) return null;
  const src = `/api/media/${message.mediaId}`;
  if (message.kind === "image")
    return (
      <a href={src} target="_blank" rel="noreferrer" className="mb-1 block">
        {/* biome-ignore lint/performance/noImgElement: arquivo da API, com o cookie da sessão. */}
        <img
          src={src}
          alt={name ?? "Imagem"}
          className="max-h-60 max-w-full rounded-[14px] object-cover"
        />
      </a>
    );
  if (message.kind === "audio")
    // biome-ignore lint/a11y/useMediaCaption: áudio de cliente não tem legenda.
    return <audio controls src={src} className="mb-1 max-w-full" />;
  return (
    <a
      href={src}
      className="mb-1 inline-flex items-center gap-1.5 underline underline-offset-2"
      target="_blank"
      rel="noreferrer"
    >
      <FileText className="size-4" aria-hidden="true" />
      {name ?? "Abrir documento"}
    </a>
  );
}

/**
 * Balão de uma mensagem: do contato à esquerda; do bot, da equipe e do sistema à direita (é o
 * lado do atendimento). Resposta do bot mostra os passos; envio com erro oferece tentar de novo.
 */
export function MessageBubble({
  message,
  timeZone,
  mediaName,
  onRetry,
  retrying,
}: {
  message: Message;
  timeZone: string;
  mediaName: string | null;
  onRetry: (message: Message) => void;
  retrying: boolean;
}) {
  if (message.author === "system")
    return (
      <li className="mx-auto max-w-[85%] rounded-full bg-muted px-3 py-1 text-center text-footnote text-muted-foreground">
        <span className="sr-only">{AUTHOR_LABEL.system}: </span>
        {message.text}
      </li>
    );
  const fromContact = message.direction === "in";
  return (
    <li className={cn("flex max-w-[85%] flex-col", fromContact ? "mr-auto" : "ml-auto items-end")}>
      <span className="mb-0.5 px-1 text-caption text-muted-foreground">
        {AUTHOR_LABEL[message.author]} · {formatDateTime(message.createdAt, timeZone)}
      </span>
      <div
        className={cn(
          "rounded-[20px] px-3.5 py-2 text-body break-words whitespace-pre-wrap",
          fromContact
            ? "rounded-bl-[6px] bg-bubble-in"
            : message.author === "bot"
              ? "rounded-br-[6px] bg-info-soft"
              : "rounded-br-[6px] bg-primary text-primary-foreground",
          message.sendStatus === "erro" && "opacity-70",
        )}
      >
        <Media message={message} name={mediaName} />
        {message.text}
      </div>
      {message.sendStatus === "pendente" ? (
        <span className="px-1 text-caption text-muted-foreground">Enviando…</span>
      ) : null}
      {message.sendStatus === "aguardando_limite" ? (
        <span className="px-1 text-caption text-atencao-strong">Aguardando limite de envio</span>
      ) : null}
      {message.sendStatus === "cancelada" ? (
        <span className="px-1 text-caption text-muted-foreground">Envio cancelado</span>
      ) : null}
      {message.sendStatus === "erro" ? (
        <SendError error={message.sendError} retrying={retrying} onRetry={() => onRetry(message)} />
      ) : null}
      {message.author === "bot" && message.agentRunId ? (
        <BotSteps runId={message.agentRunId} />
      ) : null}
    </li>
  );
}

function SendError({
  error,
  retrying,
  onRetry,
  onDiscard,
}: {
  error: string | null;
  retrying: boolean;
  onRetry: () => void;
  onDiscard?: () => void;
}) {
  return (
    <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 rounded-(--radius-row) bg-destructive-soft px-3 py-1.5 text-footnote">
      <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden="true" />
      <span className="font-medium text-destructive-strong">Não foi enviada</span>
      {error ? <span className="text-destructive-strong/80">{error}</span> : null}
      <Button variant="ghost" size="xs" disabled={retrying} onClick={onRetry}>
        <RotateCcw data-icon="inline-start" />
        {retrying ? "Tentando…" : "Tentar de novo"}
      </Button>
      {onDiscard ? (
        <Button variant="ghost" size="icon-xs" aria-label="Descartar" onClick={onDiscard}>
          <X />
        </Button>
      ) : null}
    </div>
  );
}

/** Envio que nem chegou a virar mensagem (falhou o POST). */
export function FailedBubble({
  item,
  onRetry,
  onDiscard,
}: {
  item: FailedSend;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  return (
    <li className="ml-auto flex max-w-[85%] flex-col items-end">
      <div className="rounded-[20px] rounded-br-[6px] bg-primary px-3.5 py-2 text-body break-words whitespace-pre-wrap text-primary-foreground opacity-70">
        {item.mediaName ? (
          <span className="mb-1 block text-footnote">📎 {item.mediaName}</span>
        ) : null}
        {item.text}
      </div>
      <SendError
        error={item.error}
        retrying={item.retrying}
        onRetry={onRetry}
        onDiscard={onDiscard}
      />
    </li>
  );
}
