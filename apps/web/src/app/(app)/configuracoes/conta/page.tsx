import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { getIdentity } from "@/lib/server-api";
import { ContaForms } from "./conta-forms";

export const metadata: Metadata = { title: "Conta" };

/** Lista IANA do servidor (a mesma família de fusos que a API aceita). */
function timezones(current: string): string[] {
  const list = new Set(Intl.supportedValuesOf("timeZone"));
  list.add("UTC");
  list.add(current);
  return [...list].sort();
}

export default async function ContaPage() {
  const identity = await getIdentity();
  if (!identity) redirect("/entrar");
  return (
    <>
      <BackLink href="/configuracoes" label="Configurações" />
      <PageHeader title="Conta" subtitle={identity.user.email} />
      <ContaForms
        workspace={identity.workspace}
        timezones={timezones(identity.workspace.timezone)}
      />
    </>
  );
}
