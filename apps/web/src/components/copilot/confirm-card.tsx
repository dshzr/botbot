"use client";

import { FiShieldOff as ShieldAlert } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import type { CopilotPending } from "@/lib/copilot";
import { toolLabel } from "./step-card";

type Confirmacao = Extract<CopilotPending, { kind: "confirmacao" }>;

/** Ação que precisa do dono (P8-3): nada roda antes de Confirmar; Cancelar não executa. */
export function ConfirmCard({
  pending,
  busy,
  onAnswer,
}: {
  pending: Confirmacao;
  busy: boolean;
  onAnswer: (kind: "confirmar" | "cancelar") => void;
}) {
  return (
    <section
      aria-label="Confirmar ação"
      className="space-y-3 rounded-(--radius-row) border border-atencao/40 bg-atencao-soft/60 p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-atencao" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-semibold">Confirma esta ação?</p>
          <p className="text-body break-words">{pending.titulo}</p>
          {pending.tool ? (
            <p className="text-footnote text-muted-foreground">{toolLabel(pending.tool)}</p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" size="sm" disabled={busy} onClick={() => onAnswer("cancelar")}>
          Cancelar
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={() => onAnswer("confirmar")}
        >
          Confirmar
        </Button>
      </div>
    </section>
  );
}
