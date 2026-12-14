import { Sparkles } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { getIdentity, getSetupState } from "@/lib/server-api";
import { SetupForm } from "./setup-form";

export const metadata: Metadata = { title: "Primeiro acesso" };

/** Cadastro único do dono; depois que ele existe, a página não abre mais. */
export default async function ConfigurarPage() {
  const setup = await getSetupState();
  if (!setup.needsOwner) redirect((await getIdentity()) ? "/atendentes" : "/entrar");
  return (
    <AuthCard
      icon={Sparkles}
      title="Boas-vindas ao Botbot"
      description="Crie a conta do dono e dê um nome à sua empresa."
    >
      <SetupForm needsToken={setup.needsToken} />
    </AuthCard>
  );
}
