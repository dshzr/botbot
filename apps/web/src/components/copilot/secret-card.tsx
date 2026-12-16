"use client";

import { useState } from "react";
import { FiKey as KeyRound, FiLock as LockKeyhole } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type CopilotPending, copilotErrorMessage, saveSecret } from "@/lib/copilot";

type Segredo = Extract<CopilotPending, { kind: "segredo" }>;

/**
 * Campo seguro (P8-5): o valor vai direto ao conector (PATCH /api/connectors/:id) e some da tela;
 * o Copiloto só recebe "preenchido" (`segredo_ok`).
 */
export function SecretCard({
  pending,
  busy,
  onAnswer,
}: {
  pending: Segredo;
  busy: boolean;
  onAnswer: (kind: "segredo_ok" | "cancelar") => Promise<void> | void;
}) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const disabled = busy || saving;
  const inputId = `segredo-${pending.id}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const v = value.trim();
    if (!v || disabled) return;
    setSaving(true);
    setError(null);
    try {
      await saveSecret(pending.connectorId, pending.nome, v);
      setValue("");
      await onAnswer("segredo_ok");
    } catch (err) {
      setError(copilotErrorMessage(err, "Não deu para salvar. Tente de novo."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-label="Preencher segredo"
      className="space-y-3 rounded-(--radius-row) border border-border bg-secondary/60 p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <KeyRound className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-semibold">
            {pending.conector ? `Segredo do conector ${pending.conector}` : "Segredo do conector"}
          </p>
          <p className="flex items-center gap-1 text-footnote text-muted-foreground">
            <LockKeyhole className="size-3.5 shrink-0" aria-hidden="true" />O valor vai direto para
            o conector. O Copiloto só fica sabendo que foi preenchido.
          </p>
        </div>
      </div>
      <form className="space-y-2" onSubmit={save} autoComplete="off">
        <label htmlFor={inputId} className="text-sm font-medium">
          {pending.rotulo}
        </label>
        <Input
          id={inputId}
          type="password"
          autoComplete="new-password"
          spellCheck={false}
          value={value}
          disabled={disabled}
          onChange={(e) => setValue(e.target.value)}
          className="bg-background font-mono"
        />
        {error ? (
          <p role="alert" className="text-footnote text-destructive-strong">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => void onAnswer("cancelar")}
          >
            Agora não
          </Button>
          <Button type="submit" size="sm" disabled={disabled || !value.trim()}>
            {saving ? "Salvando…" : "Salvar com segurança"}
          </Button>
        </div>
      </form>
    </section>
  );
}
