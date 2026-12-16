"use client";

import { FiAlertTriangle as TriangleAlert } from "react-icons/fi";
import { ChoiceList } from "@/components/attendant-editor/shared";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import type { AttendantSummary } from "@/lib/attendants";
import { type InboxMode, MODE_OPTIONS, needsAttendantWarning } from "@/lib/inboxes";

/** Modo da caixa em linhas de rádio (Atendente IA · Equipe no horário, IA fora · Só a equipe). */
export function ModeSelect({
  value,
  onValueChange,
}: {
  value: InboxMode;
  onValueChange: (mode: InboxMode) => void;
}) {
  return (
    <ChoiceList label="Modo" value={value} onValueChange={onValueChange} options={MODE_OPTIONS} />
  );
}

/**
 * Escolha do atendente da caixa. No modo humano fica desabilitada (o servidor zera o campo).
 * Modo com bot e sem atendente mostra o aviso: hoje as mensagens ficam sem resposta.
 */
export function AttendantSelect({
  id,
  mode,
  value,
  onValueChange,
  attendants,
  invalid,
  disabled,
}: {
  id: string;
  mode: InboxMode;
  value: string;
  onValueChange: (attendantId: string) => void;
  attendants: readonly AttendantSummary[];
  invalid?: boolean;
  disabled?: boolean;
}) {
  const humano = mode === "humano";
  return (
    <div className="space-y-2">
      <NativeSelect
        id={id}
        value={humano ? "" : value}
        disabled={disabled || humano}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={humano ? `${id}-humano` : undefined}
        onChange={(e) => onValueChange(e.target.value)}
      >
        <NativeSelectOption value="">Sem atendente</NativeSelectOption>
        {attendants.map((a) => (
          <NativeSelectOption key={a.id} value={a.id}>
            {a.name}
            {a.status === "paused" ? " (pausado)" : ""}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {humano ? (
        <p id={`${id}-humano`} className="text-footnote text-muted-foreground">
          No modo “Só a equipe” a caixa fica sem atendente.
        </p>
      ) : null}
      {needsAttendantWarning(mode, value) ? <NoAttendantWarning /> : null}
    </div>
  );
}

export function NoAttendantWarning() {
  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-(--radius-row) bg-atencao-soft px-4 py-3 text-body text-atencao-strong"
    >
      <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
      <p>
        <strong className="font-semibold">Sem atendente, as mensagens ficam sem resposta.</strong>{" "}
        Escolha um atendente ou mude o modo para “Só a equipe”.
      </p>
    </div>
  );
}
