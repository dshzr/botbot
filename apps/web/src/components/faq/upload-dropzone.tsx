"use client";

import { useRef, useState } from "react";
import { FiUpload as Upload } from "react-icons/fi";
import { cn } from "@/lib/utils";

/** Área de arrastar ou escolher um arquivo; quem usa decide o que fazer com ele. */
export function UploadDropzone({
  onFile,
  disabled,
}: {
  onFile: (file: File) => void;
  disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  function take(files: FileList | null) {
    for (const file of Array.from(files ?? [])) onFile(file);
    if (input.current) input.current.value = "";
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: só recebe arquivos soltos; o botão interno é o caminho por teclado.
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (!disabled) take(e.dataTransfer.files);
      }}
      className={cn(
        "flex flex-col items-center gap-2 rounded-(--radius-card) border-2 border-dashed border-border bg-card px-6 py-8 text-center transition-colors",
        over && "border-primary bg-info-soft",
      )}
    >
      <Upload aria-hidden="true" className="size-6 text-primary" />
      <p className="text-body">
        Arraste um arquivo aqui ou{" "}
        <button
          type="button"
          disabled={disabled}
          onClick={() => input.current?.click()}
          className="text-primary hover:underline disabled:opacity-50"
        >
          escolha no computador
        </button>
      </p>
      <p className="text-footnote text-muted-foreground">PDF, DOCX, TXT ou Markdown, até 20 MB.</p>
      <input
        ref={input}
        type="file"
        aria-label="Escolher arquivo"
        accept=".pdf,.docx,.txt,.md,.markdown"
        className="sr-only"
        tabIndex={-1}
        disabled={disabled}
        onChange={(e) => take(e.target.files)}
      />
    </div>
  );
}
