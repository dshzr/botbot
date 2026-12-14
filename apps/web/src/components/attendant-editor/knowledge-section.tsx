import { BookOpenText } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { SectionHeader } from "./shared";

/** Conhecimento: os FAQs que o atendente consulta (chegam com o plano do FAQ). */
export function KnowledgeSection() {
  return (
    <>
      <SectionHeader title="Conhecimento">
        De onde o atendente tira as respostas sobre o seu negócio.
      </SectionHeader>
      <EmptyState
        icon={BookOpenText}
        title="Nenhum FAQ para escolher"
        action={
          <Link href="/faq" className={buttonVariants({ variant: "secondary" })}>
            Abrir FAQ de Atendimento
          </Link>
        }
      >
        Os FAQs e documentos que você criar em FAQ de Atendimento aparecem aqui, para escolher quais
        este atendente consulta. Chega numa próxima etapa.
      </EmptyState>
    </>
  );
}
