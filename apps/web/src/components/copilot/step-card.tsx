import { cn } from "cn";
import Link from "next/link";
import {
  FiArrowUpRight as ArrowUpRight,
  FiCheckCircle as CircleCheck,
  FiXCircle as CircleX,
  FiLoader as LoaderCircle,
} from "react-icons/fi";
import type { CopilotStep } from "@/lib/copilot";

/** "criar_atendente" → "Criar atendente". */
export function toolLabel(tool: string): string {
  const words = tool.replaceAll("_", " ").trim();
  return words ? words[0]?.toUpperCase() + words.slice(1) : tool;
}

const STATUS = {
  rodando: { icon: LoaderCircle, label: "Rodando", className: "animate-spin text-primary" },
  ok: { icon: CircleCheck, label: "Feito", className: "text-ok" },
  erro: { icon: CircleX, label: "Falhou", className: "text-destructive" },
} as const;

/** Cartão de uma ação do Copiloto: o que fez, se deu certo e o link para o item. */
export function StepCard({ step }: { step: CopilotStep }) {
  const s = STATUS[step.status];
  return (
    <li
      aria-label={`${toolLabel(step.tool)}: ${s.label}`}
      className={cn(
        "flex items-start gap-2.5 rounded-(--radius-row) border border-border/70 bg-background/60 px-3 py-2.5",
        step.status === "erro" && "border-destructive/30 bg-destructive-soft/40",
      )}
    >
      <s.icon className={cn("mt-0.5 size-4 shrink-0", s.className)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium" title={step.title}>
          {toolLabel(step.tool)}
          <span className="sr-only"> ({s.label})</span>
        </p>
        {step.summary ? (
          <p
            className={cn(
              "text-footnote break-words",
              step.status === "erro" ? "text-destructive-strong" : "text-muted-foreground",
            )}
          >
            {step.summary}
          </p>
        ) : step.status === "rodando" ? (
          <p className="text-footnote text-muted-foreground">Trabalhando…</p>
        ) : null}
      </div>
      {step.link && step.status === "ok" ? (
        <Link
          href={step.link}
          className="flex shrink-0 items-center gap-0.5 text-footnote font-medium text-primary hover:underline"
        >
          Abrir
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      ) : null}
    </li>
  );
}
