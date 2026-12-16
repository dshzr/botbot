"use client";

import { useRef } from "react";
import { FiFileText as FileText, FiPaperclip as Paperclip, FiX as X } from "react-icons/fi";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ACCEPT_ATTR, formatSize, MAX_FILES, pickFiles } from "@/lib/copilot";

/** Clipe do campo de mensagem: PDF, TXT, MD ou DOCX, até 10 MB cada e 5 por mensagem. */
export function AttachButton({
  files,
  onChange,
  disabled,
}: {
  files: File[];
  onChange: (files: File[]) => void;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept={ACCEPT_ATTR}
        multiple
        hidden
        aria-label="Arquivos para anexar"
        onChange={(e) => {
          const { accepted, errors } = pickFiles(files, Array.from(e.target.files ?? []));
          for (const msg of errors) toast.error(msg);
          if (accepted.length) onChange([...files, ...accepted]);
          e.target.value = "";
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="Anexar arquivo"
        title="Anexar PDF, TXT, MD ou DOCX (até 10 MB, 5 por mensagem)"
        className="shrink-0"
        disabled={disabled || files.length >= MAX_FILES}
        onClick={() => ref.current?.click()}
      >
        <Paperclip className="size-5" />
      </Button>
    </>
  );
}

/** Arquivos escolhidos (com remover) ou já enviados (só leitura). */
export function AttachmentChips({
  items,
  onRemove,
  align = "start",
}: {
  items: { name: string; size: number }[];
  onRemove?: (index: number) => void;
  align?: "start" | "end";
}) {
  if (items.length === 0) return null;
  return (
    <ul
      aria-label="Anexos"
      className={`flex flex-wrap gap-1.5 ${align === "end" ? "justify-end" : ""}`}
    >
      {items.map((f, i) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: a lista não reordena.
          key={`${f.name}-${i}`}
          className="flex max-w-64 items-center gap-1.5 rounded-full bg-secondary py-1 pr-1.5 pl-2.5 text-footnote"
        >
          <FileText className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span className="min-w-0 truncate">{f.name}</span>
          <span className="shrink-0 text-muted-foreground">{formatSize(f.size)}</span>
          {onRemove ? (
            <button
              type="button"
              aria-label={`Remover ${f.name}`}
              onClick={() => onRemove(i)}
              className="flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-muted"
            >
              <X className="size-3" strokeWidth={3} />
            </button>
          ) : (
            <span className="w-1" />
          )}
        </li>
      ))}
    </ul>
  );
}
