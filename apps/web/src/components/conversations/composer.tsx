"use client";

import { renderQuickReply } from "@botbot/core/quick-reply";
import { useId, useRef, useState } from "react";
import {
  FiArrowUp as ArrowUp,
  FiLoader as Loader2,
  FiPaperclip as Paperclip,
  FiX as X,
} from "react-icons/fi";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api";
import {
  type ConversationState,
  conversationError,
  fileProblem,
  MAX_TEXT,
  MEDIA_TYPES,
  type QuickReply,
} from "@/lib/conversations";
import { cn } from "@/lib/utils";
import { EmojiPicker } from "./emoji-picker";
import { matchQuickReplies, QuickReplyMenu } from "./quick-reply-menu";

export type Outgoing = { text: string; mediaId: string | null; mediaName: string | null };

type Attachment =
  { status: "uploading"; name: string } | { status: "ready"; name: string; id: string };

/** `/atalho` sozinho no campo (sem espaço) abre as respostas rápidas. */
function slashQuery(text: string): string | null {
  const m = /^\/([^\s/]*)$/.exec(text);
  return m ? (m[1] ?? "") : null;
}

/**
 * Campo de mensagem da equipe: texto (Enter envia, Shift+Enter quebra linha), `/` para respostas
 * rápidas já preenchidas com o nome do contato, anexo (sobe na hora) e emoji. Numa conversa com o
 * bot, avisa que enviar assume a conversa.
 */
export function Composer({
  state,
  contactName,
  quickReplies,
  onSend,
}: {
  state: ConversationState;
  contactName: string | null;
  quickReplies: readonly QuickReply[];
  onSend: (out: Outgoing) => void;
}) {
  const menuId = useId();
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [active, setActive] = useState(0);
  const [menuClosed, setMenuClosed] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const query = menuClosed ? null : slashQuery(text);
  const matches = query === null ? [] : matchQuickReplies(quickReplies, query);
  const menuOpen = query !== null;

  if (state === "encerrada")
    return (
      <p className="m-3 rounded-(--radius-row) bg-secondary px-4 py-3 text-center text-body text-muted-foreground">
        Esta conversa foi encerrada.
      </p>
    );

  const uploading = attachment?.status === "uploading";
  const canSend =
    !uploading && text.length <= MAX_TEXT && (text.trim() !== "" || attachment?.status === "ready");

  function pick(reply: QuickReply) {
    setText(renderQuickReply(reply.text, { name: contactName }));
    setActive(0);
    inputRef.current?.focus();
  }

  function insert(emoji: string) {
    const el = inputRef.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + emoji + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + emoji.length;
      el?.setSelectionRange(pos, pos);
    });
  }

  async function upload(file: File) {
    const problem = fileProblem(file);
    if (problem) {
      toast.error(problem);
      return;
    }
    setAttachment({ status: "uploading", name: file.name });
    const form = new FormData();
    form.append("file", file);
    try {
      const media = await apiFetch<{ id: string }>("/api/media", { method: "POST", body: form });
      setAttachment({ status: "ready", name: file.name, id: media.id });
    } catch (err) {
      setAttachment(null);
      toast.error(conversationError(err));
    }
  }

  function send() {
    if (!canSend) return;
    onSend({
      text: text.trim(),
      mediaId: attachment?.status === "ready" ? attachment.id : null,
      mediaName: attachment?.name ?? null,
    });
    setText("");
    setAttachment(null);
    setMenuClosed(false);
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (menuOpen && matches.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        setActive((a) => (a + delta + matches.length) % matches.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const reply = matches[Math.min(active, matches.length - 1)];
        if (reply) pick(reply);
        return;
      }
    }
    if (menuOpen && e.key === "Escape") {
      e.preventDefault();
      setMenuClosed(true);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  }

  return (
    <div className="shrink-0 px-3 pt-1 pb-3">
      {menuOpen ? (
        <QuickReplyMenu
          id={menuId}
          items={matches}
          active={Math.min(active, Math.max(0, matches.length - 1))}
          onPick={pick}
          onHover={setActive}
        />
      ) : null}
      {state === "bot" && text.trim() !== "" && !menuOpen ? (
        <p role="status" className="mb-1.5 px-2 text-footnote text-atencao-strong">
          Ao enviar, você assume a conversa e o bot para de responder.
        </p>
      ) : null}
      {attachment ? (
        <div className="mb-2 flex px-1">
          <span className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full bg-secondary pr-1 pl-3 text-footnote">
            {uploading ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Paperclip className="size-3.5" aria-hidden="true" />
            )}
            <span className="truncate">{attachment.name}</span>
            {uploading ? <span className="sr-only">enviando</span> : null}
            <button
              type="button"
              aria-label={`Remover ${attachment.name}`}
              onClick={() => setAttachment(null)}
              className="flex size-6 items-center justify-center rounded-full hover:bg-foreground/10"
            >
              <X className="size-3.5" />
            </button>
          </span>
        </div>
      ) : null}
      <form
        className="glass flex items-end gap-1 rounded-[24px] p-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <input
          ref={fileRef}
          type="file"
          aria-label="Anexar arquivo"
          accept={MEDIA_TYPES.join(",")}
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Anexar"
          title="Anexar imagem, PDF ou áudio (até 10 MB)"
          className="shrink-0"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
        >
          <Paperclip className="size-5" />
        </Button>
        <EmojiPicker onPick={insert} />
        <textarea
          ref={inputRef}
          aria-label="Mensagem"
          aria-controls={menuOpen && matches.length > 0 ? menuId : undefined}
          aria-expanded={menuOpen}
          aria-autocomplete="list"
          role="combobox"
          maxLength={MAX_TEXT}
          rows={1}
          placeholder="Mensagem ( / para respostas rápidas)"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            if (!e.target.value.startsWith("/")) setMenuClosed(false);
          }}
          onKeyDown={onKeyDown}
          className="field-sizing-content max-h-36 min-h-8 min-w-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[17px] leading-snug outline-none placeholder:text-muted-foreground md:text-[15px]"
        />
        <Button
          type="submit"
          size="icon-sm"
          aria-label="Enviar"
          className={cn("shrink-0", !canSend && "shadow-none")}
          disabled={!canSend}
        >
          <ArrowUp className="size-4.5" strokeWidth={2.6} />
        </Button>
      </form>
    </div>
  );
}
