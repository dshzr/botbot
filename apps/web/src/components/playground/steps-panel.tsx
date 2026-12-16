"use client";

import { cn } from "cn";
import {
  FiBookOpen as BookOpenText,
  FiChevronRight as ChevronRight,
  FiAlertCircle as CircleAlert,
  FiClock as Clock,
  FiLayers as Cpu,
  FiLoader as LoaderCircle,
  FiTool as Wrench,
} from "react-icons/fi";
import { Badge } from "@/components/ui/badge";
import { costLabel, type TurnKnowledge, type TurnStep, type TurnUsage } from "@/lib/playground";

export type TurnInfo = {
  id: string;
  number: number;
  /** Texto da mensagem que abriu o turno (para reconhecer na lista). */
  prompt: string;
  status: "running" | "done" | "error" | "aborted";
  steps: TurnStep[];
  /** Trechos do FAQ do turno; `null` quando o atendente não tem FAQ. */
  knowledge: TurnKnowledge | null;
  usage: TurnUsage | null;
  durationMs: number | null;
};

const integer = new Intl.NumberFormat("pt-BR");

/** 850 → "850 ms"; 2300 → "2,3 s". */
export function formatMs(ms: number): string {
  if (ms < 1000) return `${integer.format(Math.round(ms))} ms`;
  return `${(ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;
}

function pretty(value: unknown): string {
  if (value === undefined) return "—";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

function StepRow({ step }: { step: TurnStep }) {
  const failed = step.error !== null;
  return (
    <li className="py-3">
      <div className="flex items-center gap-2.5">
        <span
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-[8px] text-white",
            failed ? "bg-destructive" : "bg-primary",
          )}
          aria-hidden="true"
        >
          {failed ? <CircleAlert className="size-4" /> : <Wrench className="size-4" />}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-footnote font-medium">
          {step.name}
        </span>
        <span className="shrink-0 text-footnote text-muted-foreground tabular-nums">
          {formatMs(step.ms)}
        </span>
      </div>
      {failed ? (
        <p className="mt-1.5 pl-9.5 text-footnote break-words text-destructive">{step.error}</p>
      ) : null}
      <details className="group mt-1.5 pl-9.5">
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-footnote text-primary select-none [&::-webkit-details-marker]:hidden">
          <ChevronRight
            className="size-3.5 transition-transform group-open:rotate-90"
            aria-hidden="true"
          />
          Entrada e saída
        </summary>
        <div className="mt-2 space-y-2">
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
              <pre className="max-h-48 overflow-auto rounded-[10px] bg-muted px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words">
                {pretty(value)}
              </pre>
            </div>
          ))}
        </div>
      </details>
    </li>
  );
}

function KnowledgeBlock({ knowledge }: { knowledge: TurnKnowledge }) {
  return (
    <section className="mt-2 border-t border-border/70 pt-3" aria-label="Trechos do FAQ">
      <h4 className="mb-1.5 flex items-center gap-1.5 text-caption font-semibold tracking-wide text-muted-foreground uppercase">
        <BookOpenText className="size-3.5" aria-hidden="true" />
        Trechos do FAQ
      </h4>
      {knowledge.warning ? (
        <p className="text-footnote text-destructive">{knowledge.warning}</p>
      ) : null}
      {knowledge.hits.length > 0 ? (
        <ul className="space-y-2">
          {knowledge.hits.map((hit, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lista fixa por turno.
            <li key={i} className="rounded-[10px] bg-muted px-3 py-2 text-footnote">
              <p className="flex items-center gap-2 font-medium">
                <span className="min-w-0 flex-1 truncate">
                  {hit.sourceTitle ?? (hit.title ? `Pergunta: ${hit.title}` : "Pergunta manual")}
                  {hit.page !== null ? ` · p. ${hit.page}` : ""}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">
                  {hit.score.toLocaleString("pt-BR", { maximumFractionDigits: 3 })}
                </span>
              </p>
              <p className="mt-1 break-words whitespace-pre-wrap text-muted-foreground">
                {hit.preview}
              </p>
            </li>
          ))}
        </ul>
      ) : knowledge.warning ? null : (
        <p className="text-footnote text-muted-foreground">Nenhum trecho encontrado.</p>
      )}
    </section>
  );
}

function TurnCard({ turn }: { turn: TurnInfo }) {
  const { usage } = turn;
  const cost = usage ? costLabel(usage) : null;
  return (
    <section
      aria-label={`Turno ${turn.number}`}
      className="rounded-(--radius-row) bg-card px-4 py-3.5 shadow-(--surface-shadow)"
    >
      <header className="flex items-center gap-2">
        <h3 className="text-footnote font-semibold">Turno {turn.number}</h3>
        <span className="min-w-0 flex-1 truncate text-footnote text-muted-foreground">
          “{turn.prompt || "imagem"}”
        </span>
        {turn.status === "running" ? (
          <LoaderCircle
            className="size-4 shrink-0 animate-spin text-muted-foreground"
            aria-label="Respondendo"
          />
        ) : null}
      </header>

      {turn.steps.length > 0 ? (
        <ul className="mt-1 divide-y divide-border/70" aria-label="Ferramentas chamadas">
          {turn.steps.map((step, i) => (
            // Os passos só crescem no fim: a posição identifica o passo.
            // biome-ignore lint/suspicious/noArrayIndexKey: lista só de acréscimo.
            <StepRow key={i} step={step} />
          ))}
        </ul>
      ) : turn.status !== "running" ? (
        <p className="mt-1.5 text-footnote text-muted-foreground">Nenhuma ferramenta chamada.</p>
      ) : null}

      {turn.knowledge ? <KnowledgeBlock knowledge={turn.knowledge} /> : null}

      {usage || turn.durationMs !== null ? (
        <dl className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-border/70 pt-3 text-footnote">
          {usage ? (
            <>
              <div className="flex items-center gap-1">
                <dt className="text-muted-foreground">Tokens</dt>
                <dd className="font-medium tabular-nums">
                  {integer.format(usage.inputTokens)} → {integer.format(usage.outputTokens)}
                </dd>
              </div>
              <div className="flex min-w-0 items-center gap-1">
                <dt>
                  <Cpu className="size-3.5 text-muted-foreground" aria-label="Modelo" />
                </dt>
                <dd className="truncate font-mono font-medium">{usage.model}</dd>
              </div>
              {cost ? (
                <div className="flex items-center gap-1">
                  <dt className="text-muted-foreground">Custo</dt>
                  <dd className="font-medium">{cost}</dd>
                </div>
              ) : null}
            </>
          ) : null}
          {turn.durationMs !== null ? (
            <div className="flex items-center gap-1">
              <dt>
                <Clock className="size-3.5 text-muted-foreground" aria-label="Tempo total" />
              </dt>
              <dd className="font-medium tabular-nums">{formatMs(turn.durationMs)}</dd>
            </div>
          ) : null}
          {usage?.usedFallback ? <Badge variant="atencao">Usou o modelo de reserva</Badge> : null}
        </dl>
      ) : null}
    </section>
  );
}

/** O que o atendente fez em cada turno: ferramentas (entrada e saída), tokens, modelo e tempo. */
export function StepsPanel({ turns, className }: { turns: TurnInfo[]; className?: string }) {
  return (
    <div className={cn("space-y-3", className)}>
      {turns.length === 0 ? (
        <p className="px-1 text-footnote text-muted-foreground">
          A cada resposta, aparecem aqui as ferramentas que o atendente chamou, os tokens, o modelo
          e o tempo.
        </p>
      ) : (
        [...turns].reverse().map((t) => <TurnCard key={t.id} turn={t} />)
      )}
    </div>
  );
}
