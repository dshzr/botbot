import { Inbox } from "lucide-react";
import type { Metadata } from "next";
import { ComingSoon } from "@/components/coming-soon";

export const metadata: Metadata = { title: "Caixas de Entrada" };

export default function CaixasDeEntradaPage() {
  return (
    <ComingSoon
      icon={Inbox}
      title="Caixas de Entrada"
      subtitle="Os canais por onde as conversas chegam."
    />
  );
}
