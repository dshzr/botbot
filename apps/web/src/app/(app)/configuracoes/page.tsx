import type { Metadata } from "next";
import Link from "next/link";
import {
  FiChevronRight as ChevronRight,
  FiLayers as Cpu,
  FiShare2 as Network,
  FiUser as UserRound,
} from "react-icons/fi";
import { PageHeader } from "@/components/page-header";

export const metadata: Metadata = { title: "Configurações" };

const ITENS = [
  {
    href: "/configuracoes/conta",
    titulo: "Conta",
    detalhe: "Nome do workspace, fuso horário e senha",
    icone: UserRound,
  },
  {
    href: "/configuracoes/provedores",
    titulo: "Provedores de IA",
    detalhe: "Chaves do OpenRouter, Anthropic, OpenAI, Google e compatíveis",
    icone: Cpu,
  },
  {
    href: "/configuracoes/embeddings",
    titulo: "Embeddings",
    detalhe: "Modelo que indexa o FAQ para a busca e progresso da reindexação",
    icone: Network,
  },
];

/** Lista agrupada no estilo Ajustes do iOS. */
export default function ConfiguracoesPage() {
  return (
    <>
      <PageHeader title="Configurações" subtitle="Ajustes do workspace e dos provedores de IA." />
      <h2 className="section-label mb-2">Geral</h2>
      <ul className="divide-y divide-border/70 overflow-hidden rounded-(--radius-card) bg-card shadow-(--surface-shadow)">
        {ITENS.map((i) => (
          <li key={i.href}>
            <Link
              href={i.href}
              className="flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/50"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-primary text-primary-foreground">
                <i.icone className="size-[18px]" strokeWidth={2.2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-headline font-medium">{i.titulo}</span>
                <span className="block truncate text-footnote text-muted-foreground">
                  {i.detalhe}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
