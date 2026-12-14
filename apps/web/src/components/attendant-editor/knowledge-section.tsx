"use client";

import { BookOpenText, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { apiFetch, errorMessage } from "@/lib/api";
import type { FaqSummary } from "@/lib/faq";
import { ListGroup, SectionHeader, type SectionProps } from "./shared";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Conhecimento: os FAQs do workspace que o atendente consulta (`config.knowledge.faqIds`). */
export function KnowledgeSection({ draft, update }: SectionProps) {
  const [faqs, setFaqs] = useState<FaqSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const selected = draft.config.knowledge.faqIds;

  useEffect(() => {
    let alive = true;
    apiFetch<FaqSummary[]>("/api/faqs")
      .then((rows) => {
        if (!alive) return;
        setFaqs(rows);
        // Um FAQ apagado não pode ir no PUT (a API recusa com `faq_invalido`).
        const known = new Set(rows.map((f) => f.id));
        update((d) => {
          const kept = d.config.knowledge.faqIds.filter((id) => known.has(id));
          if (kept.length !== d.config.knowledge.faqIds.length) d.config.knowledge.faqIds = kept;
        });
      })
      .catch((err) => alive && setFailure(errorMessage(err, "Não consegui carregar os FAQs.")));
    return () => {
      alive = false;
    };
  }, [update]);

  function toggle(id: string, on: boolean) {
    update((d) => {
      const rest = d.config.knowledge.faqIds.filter((x) => x !== id);
      d.config.knowledge.faqIds = on ? [...rest, id] : rest;
    }, "knowledge.faqIds");
  }

  const manage = (
    <Link href="/faq" className={buttonVariants({ variant: "secondary" })}>
      Gerenciar FAQs
    </Link>
  );

  return (
    <>
      <SectionHeader title="Conhecimento">
        De onde o atendente tira as respostas sobre o seu negócio.
      </SectionHeader>
      {failure ? (
        <p role="alert" className="text-footnote text-destructive">
          {failure}
        </p>
      ) : faqs === null ? (
        <p className="text-footnote text-muted-foreground">Carregando FAQs…</p>
      ) : faqs.length === 0 ? (
        <EmptyState icon={BookOpenText} title="Nenhum FAQ para escolher" action={manage}>
          Crie um FAQ em FAQ de Atendimento e volte aqui para escolher quais este atendente
          consulta.
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <ListGroup
            label="FAQs que este atendente consulta"
            footer="Sem nenhum marcado, o atendente responde só com o que está no prompt."
          >
            {faqs.map((faq) => (
              <label
                key={faq.id}
                htmlFor={`faq-${faq.id}`}
                className="flex cursor-pointer items-center gap-4 px-5 py-3.5"
              >
                <Checkbox
                  id={`faq-${faq.id}`}
                  checked={selected.includes(faq.id)}
                  onCheckedChange={(on) => toggle(faq.id, on)}
                  aria-label={faq.name}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-headline font-medium">{faq.name}</span>
                  <span className="block text-footnote text-muted-foreground">
                    {plural(faq.entryCount, "pergunta", "perguntas")} ·{" "}
                    {plural(faq.sourceCount, "fonte", "fontes")}
                  </span>
                  {faq.errorCount > 0 ? (
                    <span className="mt-0.5 flex items-center gap-1 text-footnote text-destructive">
                      <TriangleAlert className="size-3.5" aria-hidden="true" />
                      {plural(faq.errorCount, "fonte com erro", "fontes com erro")}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
          </ListGroup>
          {manage}
        </div>
      )}
    </>
  );
}
