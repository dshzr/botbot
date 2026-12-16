"use client";

import { useState } from "react";
import { FiCheck as Check, FiShield as ShieldCheck, FiStar as Sparkles } from "react-icons/fi";
import { Button } from "@/components/ui/button";
import { copilotApi, copilotErrorMessage } from "@/lib/copilot";

const CAN = [
  "Cria e ajusta atendentes, FAQs, caixas de entrada, conectores e respostas rápidas",
  "Transforma PDF, TXT, MD ou DOCX em perguntas e respostas",
  "Pergunta quando falta algo que só você sabe",
];

const GUARDS = [
  "Pede sua confirmação antes de apagar, desconectar o WhatsApp ou responder um cliente",
  "Nunca vê suas chaves e senhas: você preenche num campo seguro",
  "Só o dono da conta usa, e você desativa quando quiser",
];

/** Primeira tela da aba (P8-12): explica o que o Copiloto faz e as travas; Autorizar ativa. */
export function ActivationCard({ onEnabled }: { onEnabled: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function authorize() {
    setBusy(true);
    setError(null);
    try {
      await copilotApi.enable();
      onEnabled();
    } catch (err) {
      setError(copilotErrorMessage(err, "Não deu para ativar. Tente de novo."));
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="ativar-copiloto"
      className="mx-auto max-w-2xl rounded-(--radius-card) bg-card p-6 shadow-(--surface-shadow) md:p-8"
    >
      <span className="mb-4 flex size-14 items-center justify-center rounded-[16px] bg-info-soft text-primary">
        <Sparkles className="size-7" strokeWidth={2} />
      </span>
      <h2 id="ativar-copiloto" className="text-title font-semibold tracking-tight">
        Ativar Copiloto
      </h2>
      <p className="mt-1.5 text-body text-muted-foreground">
        Converse com ele e ele monta o Botbot por você: “crie um atendente de pizzaria” e pronto.
      </p>

      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <div>
          <h3 className="section-label mb-2 px-0!">O que ele faz</h3>
          <ul className="space-y-2 text-body">
            {CAN.map((t) => (
              <li key={t} className="flex gap-2">
                <Check className="mt-1 size-4 shrink-0 text-ok" aria-hidden="true" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="section-label mb-2 px-0!">Travas</h3>
          <ul className="space-y-2 text-body">
            {GUARDS.map((t) => (
              <li key={t} className="flex gap-2">
                <ShieldCheck className="mt-1 size-4 shrink-0 text-primary" aria-hidden="true" />
                <span>{t}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {error ? (
        <p role="alert" className="mt-5 text-body text-destructive-strong">
          {error}
        </p>
      ) : null}
      <div className="mt-6 flex justify-end">
        <Button size="lg" disabled={busy} onClick={authorize}>
          {busy ? "Ativando…" : "Autorizar"}
        </Button>
      </div>
    </section>
  );
}
