"use client";

import { useState } from "react";
import {
  FiChevronRight as ChevronRight,
  FiAlertCircle as CircleAlert,
  FiTool as Wrench,
} from "react-icons/fi";
import { formatMs } from "@/components/playground/steps-panel";
import { apiFetch } from "@/lib/api";
import { conversationError, prettyStepText, type Run, type Step } from "@/lib/conversations";
import { cn } from "@/lib/utils";

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; steps: Step[] | null };

/**
 * Passos do atendente numa resposta do bot: recolhidos; ao abrir, carregam `GET /api/runs/:id`.
 * O texto das ferramentas aparece como foi gravado (com a máscara `••••`), em JSON bonito quando dá.
 */
export function BotSteps({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ status: "idle" });

  async function load() {
    setState({ status: "loading" });
    try {
      const run = await apiFetch<Run>(`/api/runs/${runId}`);
      setState({ status: "ready", steps: run.steps });
    } catch (err) {
      setState({ status: "error", message: conversationError(err) });
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    if (next && (state.status === "idle" || state.status === "error")) void load();
  }

  return (
    <div className="mt-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className="inline-flex items-center gap-1 rounded-full px-1 text-footnote text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          className={cn("size-3.5 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        Passos do atendente
      </button>
      {open ? (
        <div className="mt-1.5 rounded-(--radius-row) bg-muted/60 px-3 py-2 text-footnote">
          {state.status === "loading" || state.status === "idle" ? (
            <p className="text-muted-foreground" aria-busy="true">
              Carregando passos…
            </p>
          ) : state.status === "error" ? (
            <p className="text-destructive">
              {state.message}{" "}
              <button type="button" className="text-primary underline" onClick={() => void load()}>
                Tentar de novo
              </button>
            </p>
          ) : state.steps === null ? (
            <p className="text-muted-foreground">Sem detalhes</p>
          ) : state.steps.length === 0 ? (
            <p className="text-muted-foreground">Respondeu sem usar ferramentas</p>
          ) : (
            <ul className="divide-y divide-border/60">
              {state.steps.map((step, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: passos não têm id e não mudam de ordem.
                <StepRow key={i} step={step} />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}

function StepRow({ step }: { step: Step }) {
  const failed = step.error !== null;
  return (
    <li className="py-2">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-[7px] text-white",
            failed ? "bg-destructive" : "bg-primary",
          )}
          aria-hidden="true"
        >
          {failed ? <CircleAlert className="size-3.5" /> : <Wrench className="size-3.5" />}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono font-medium">{step.name}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">{formatMs(step.ms)}</span>
      </div>
      {failed ? <p className="mt-1 pl-8 break-words text-destructive">{step.error}</p> : null}
      <details className="group mt-1 pl-8">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-primary select-none [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
          Entrada e saída
        </summary>
        <div className="mt-1.5 space-y-2">
          {(
            [
              ["Entrada", step.input],
              ["Saída", step.output],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <p className="mb-1 text-caption font-semibold tracking-wide text-muted-foreground uppercase">
                {label}
              </p>
              <pre className="max-h-48 overflow-auto rounded-[10px] bg-background px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">
                {prettyStepText(value)}
              </pre>
            </div>
          ))}
        </div>
      </details>
    </li>
  );
}
