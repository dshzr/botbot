import { Bot } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Atendentes IA" };

export default function AtendentesPage() {
  return (
    <>
      <PageHeader title="Atendentes IA" subtitle="Quem responde seus clientes, com suas regras." />
      <EmptyState
        icon={Bot}
        title="Nenhum atendente ainda"
        action={
          <Link
            href="/configuracoes/provedores"
            className={buttonVariants({ variant: "secondary" })}
          >
            Configurar provedores de IA
          </Link>
        }
      >
        Comece cadastrando um provedor de IA. Depois você cria o primeiro atendente aqui.
      </EmptyState>
    </>
  );
}
