import { MessagesSquare } from "lucide-react";
import type { Metadata } from "next";
import { ComingSoon } from "@/components/coming-soon";

export const metadata: Metadata = { title: "Conversas" };

export default function ConversasPage() {
  return (
    <ComingSoon
      icon={MessagesSquare}
      title="Conversas"
      subtitle="Acompanhe e assuma as conversas com clientes."
    />
  );
}
