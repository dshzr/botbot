import { MessageSquareText } from "lucide-react";
import type { Metadata } from "next";
import { ComingSoon } from "@/components/coming-soon";

export const metadata: Metadata = { title: "Modelos" };

export default function ModelosPage() {
  return (
    <ComingSoon
      icon={MessageSquareText}
      title="Modelos"
      subtitle="Respostas rápidas e templates de mensagem."
    />
  );
}
