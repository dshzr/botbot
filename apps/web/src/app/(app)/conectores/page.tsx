import { Plug } from "lucide-react";
import type { Metadata } from "next";
import { ComingSoon } from "@/components/coming-soon";

export const metadata: Metadata = { title: "Conectores" };

export default function ConectoresPage() {
  return (
    <ComingSoon
      icon={Plug}
      title="Conectores"
      subtitle="Ferramentas e sistemas que os atendentes podem usar."
    />
  );
}
