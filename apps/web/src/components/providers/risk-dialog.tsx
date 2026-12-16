"use client";

import { useEffect, useState } from "react";
import { FiAlertTriangle as TriangleAlert } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Texto da Global Constraints do Plano 3 (não reescrever). */
export const RISK_TEXT =
  "Usar a assinatura num atendente que responde outras pessoas pode ir contra os termos do provedor. A conta pode ser limitada ou bloqueada sem aviso.";

/**
 * Aviso de risco antes do primeiro login de cada assinatura. "Continuar" só libera com a caixa
 * "Entendo o risco" marcada e fica desabilitado enquanto a confirmação é gravada.
 */
export function RiskDialog({
  open,
  brand,
  busy,
  onOpenChange,
  onConfirm,
}: {
  open: boolean;
  /** "Claude" ou "ChatGPT". */
  brand: string;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
}) {
  const [understood, setUnderstood] = useState(false);

  // Cada abertura começa com a caixa desmarcada, mesmo quando quem fecha é o cartão.
  useEffect(() => {
    if (!open) setUnderstood(false);
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        if (!next) setUnderstood(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <span className="mb-1 flex size-12 items-center justify-center rounded-[14px] bg-atencao-soft text-atencao">
            <TriangleAlert className="size-6" aria-hidden="true" />
          </span>
          <DialogTitle>Antes de conectar</DialogTitle>
          <DialogDescription>
            Você vai conectar a sua conta do {brand} para os atendentes usarem os modelos dela.
          </DialogDescription>
        </DialogHeader>
        <p className="rounded-(--radius-row) bg-atencao-soft p-4 text-body">{RISK_TEXT}</p>
        {/* biome-ignore lint/a11y/noLabelWithoutControl: o Checkbox do Base UI fica dentro do rótulo. */}
        <label className="flex cursor-pointer items-center gap-3 text-body font-medium">
          <Checkbox
            checked={understood}
            disabled={busy}
            onCheckedChange={(on) => setUnderstood(on === true)}
          />
          Entendo o risco
        </label>
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" disabled={busy} />}>
            Cancelar
          </DialogClose>
          <Button disabled={!understood || busy} onClick={onConfirm}>
            {busy ? "Confirmando…" : "Continuar"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
