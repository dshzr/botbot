import { Inbox } from "lucide-react";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { SectionHeader } from "./shared";

/** Caixas de entrada: em quais canais o atendente responde (chegam com o plano dos canais). */
export function InboxesSection() {
  return (
    <>
      <SectionHeader title="Caixas de entrada">
        Em quais canais este atendente responde.
      </SectionHeader>
      <EmptyState
        icon={Inbox}
        title="Nenhuma caixa de entrada"
        action={
          <Link href="/caixas-de-entrada" className={buttonVariants({ variant: "secondary" })}>
            Abrir Caixas de Entrada
          </Link>
        }
      >
        WhatsApp, widget do site e página pública são conectados em Caixas de Entrada, e cada caixa
        aponta para um atendente. Chega numa próxima etapa.
      </EmptyState>
    </>
  );
}
