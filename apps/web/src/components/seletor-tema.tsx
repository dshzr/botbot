"use client";

import { useState } from "react";
import { FiMonitor as Monitor, FiMoon as Moon, FiSun as Sun } from "react-icons/fi";
import { aplicarTema, type Tema } from "@/lib/theme";
import { cn } from "@/lib/utils";

const OPCOES = [
  { valor: "sistema", rotulo: "Automático", icone: Monitor },
  { valor: "claro", rotulo: "Claro", icone: Sun },
  { valor: "escuro", rotulo: "Escuro", icone: Moon },
] as const;

/**
 * Controle segmentado Automático / Claro / Escuro. Grava o cookie `tema` (o layout lê no
 * servidor e já entrega o `<html>` com `data-tema`, sem piscar) e troca na hora pelo atributo.
 */
export function SeletorTema({ inicial, className }: { inicial: Tema; className?: string }) {
  const [tema, setTema] = useState(inicial);

  return (
    <div
      role="radiogroup"
      aria-label="Aparência"
      className={cn("flex rounded-full bg-muted p-[3px]", className)}
    >
      {OPCOES.map((o) => {
        const sel = tema === o.valor;
        return (
          // biome-ignore lint/a11y/useSemanticElements: controle segmentado (botões com role radio).
          <button
            key={o.valor}
            type="button"
            role="radio"
            aria-checked={sel}
            aria-label={o.rotulo}
            title={o.rotulo}
            onClick={() => {
              setTema(o.valor);
              aplicarTema(o.valor);
            }}
            className={cn(
              "flex h-7 flex-1 items-center justify-center rounded-full px-3 outline-none transition-all focus-visible:ring-4 focus-visible:ring-ring/30",
              sel
                ? "bg-white text-foreground shadow-[0_3px_8px_rgb(0_0_0/0.12)] dark:bg-[#636366]"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <o.icone className="size-4" strokeWidth={sel ? 2.4 : 2} />
          </button>
        );
      })}
    </div>
  );
}
