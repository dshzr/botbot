"use client";

import { useState } from "react";
import { FiCheck as Check, FiCopy as Copy } from "react-icons/fi";

const LINES: { cmd: string; note?: string }[] = [
  { cmd: "git clone https://github.com/dshzr/botbot.git && cd botbot" },
  { cmd: "pnpm install" },
  { cmd: "cp .env.example .env", note: "preencha as chaves secretas" },
  { cmd: "pnpm db:up", note: "Postgres, Valkey e Ollama" },
  { cmd: "pnpm db:migrate" },
  { cmd: "pnpm dev", note: "painel em http://localhost:3000" },
];

export function Terminal() {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(LINES.map((l) => l.cmd).join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  return (
    <div className="dark-scope overflow-hidden rounded-2xl border border-white/10 bg-[#09090c] shadow-2xl">
      <div className="flex items-center gap-1.5 border-b border-white/10 px-4 py-3">
        <span className="size-2.5 rounded-full bg-[#ff5f57]" />
        <span className="size-2.5 rounded-full bg-[#febc2e]" />
        <span className="size-2.5 rounded-full bg-[#28c840]" />
        <span className="ml-3 text-xs text-white/40">terminal</span>
        <button
          type="button"
          onClick={copy}
          className="ml-auto flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-white/60 transition hover:border-white/25 hover:text-white"
        >
          {copied ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
          {copied ? "Copiado" : "Copiar"}
        </button>
      </div>
      <pre className="overflow-x-auto p-5 font-mono [scrollbar-width:none] text-[13px] leading-7">
        {LINES.map((l) => (
          <div key={l.cmd} className="whitespace-pre">
            <span className="select-none text-brand-soft">$ </span>
            <span className="text-white/90">{l.cmd}</span>
            {l.note && <span className="text-white/30">{`  # ${l.note}`}</span>}
          </div>
        ))}
      </pre>
    </div>
  );
}
