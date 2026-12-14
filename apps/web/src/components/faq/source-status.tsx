import { Badge } from "@/components/ui/badge";
import { type FaqSource, SOURCE_STATUS_LABEL } from "@/lib/faq";

const VARIANT = {
  na_fila: "secondary",
  processando: "default",
  pronto: "ok",
  erro: "destructive",
} as const;

/** Selo de status da fonte; no erro, o motivo (já em pt-BR, vindo do worker) aparece abaixo. */
export function SourceStatus({ source }: { source: Pick<FaqSource, "status" | "error"> }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <Badge variant={VARIANT[source.status]}>{SOURCE_STATUS_LABEL[source.status]}</Badge>
      {source.status === "erro" && source.error ? (
        <p className="text-footnote text-destructive-strong">{source.error}</p>
      ) : null}
    </div>
  );
}
