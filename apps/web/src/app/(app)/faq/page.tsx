import { BookOpenText } from "lucide-react";
import type { Metadata } from "next";
import { ComingSoon } from "@/components/coming-soon";

export const metadata: Metadata = { title: "FAQ de Atendimento" };

export default function FaqPage() {
  return (
    <ComingSoon
      icon={BookOpenText}
      title="FAQ de Atendimento"
      subtitle="Perguntas e respostas que os atendentes consultam."
    />
  );
}
