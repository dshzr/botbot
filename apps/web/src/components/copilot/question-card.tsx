"use client";

import { useState } from "react";
import { FiHelpCircle as MessageCircleQuestion } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { type CopilotPending, MAX_TEXT } from "@/lib/copilot";

type Pergunta = Extract<CopilotPending, { kind: "pergunta" }>;

/** Pergunta do Copiloto (P8-4): botões com as opções e resposta livre; a resposta retoma o turno. */
export function QuestionCard({
  pending,
  busy,
  onAnswer,
}: {
  pending: Pergunta;
  busy: boolean;
  onAnswer: (kind: "resposta" | "cancelar", text?: string) => void;
}) {
  const [text, setText] = useState("");
  const answer = text.trim();
  return (
    <section
      aria-label="Pergunta do Copiloto"
      className="space-y-3 rounded-(--radius-row) border border-primary/25 bg-info-soft/60 p-3.5"
    >
      <div className="flex items-start gap-2.5">
        <MessageCircleQuestion className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <p className="min-w-0 text-body font-medium break-words whitespace-pre-wrap">
          {pending.pergunta}
        </p>
      </div>
      {pending.opcoes.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {pending.opcoes.map((o) => (
            <Button
              key={o}
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => onAnswer("resposta", o)}
            >
              {o}
            </Button>
          ))}
        </div>
      ) : null}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (answer && !busy) onAnswer("resposta", answer);
        }}
      >
        <Textarea
          aria-label="Sua resposta"
          placeholder={pending.opcoes.length ? "Ou escreva outra resposta" : "Sua resposta"}
          rows={2}
          maxLength={MAX_TEXT}
          value={text}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          className="bg-background"
        />
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => onAnswer("cancelar")}
          >
            Não responder
          </Button>
          <Button type="submit" size="sm" disabled={busy || !answer}>
            Responder
          </Button>
        </div>
      </form>
    </section>
  );
}
