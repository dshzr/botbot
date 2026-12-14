import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import type { Provider } from "@/lib/providers";
import { serverGetJson } from "@/lib/server-api";
import { ProvidersView } from "./providers-view";

export const metadata: Metadata = { title: "Provedores de IA" };

export default async function ProvedoresPage() {
  const providers = await serverGetJson<Provider[]>("/api/providers");
  if (!providers) redirect("/entrar");
  return (
    <>
      <BackLink href="/configuracoes" label="Configurações" />
      <ProvidersView providers={providers} />
    </>
  );
}
