import { MessageCircle } from "lucide-react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthCard } from "@/components/auth-card";
import { getIdentity, getSetupState } from "@/lib/server-api";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Entrar" };

export default async function EntrarPage() {
  if ((await getSetupState()).needsOwner) redirect("/configurar");
  if (await getIdentity()) redirect("/atendentes");
  return (
    <AuthCard
      icon={MessageCircle}
      title="Entrar no Botbot"
      description="Use o e-mail e a senha do dono."
    >
      <LoginForm />
    </AuthCard>
  );
}
