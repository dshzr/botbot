import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import type { EmbeddingSettings } from "@/lib/embeddings";
import type { Provider } from "@/lib/providers";
import { serverGetJson } from "@/lib/server-api";
import { EmbeddingsView } from "./embeddings-view";

export const metadata: Metadata = { title: "Embeddings" };

export default async function EmbeddingsPage() {
  const [settings, providers] = await Promise.all([
    serverGetJson<EmbeddingSettings>("/api/workspace/embedding"),
    serverGetJson<Provider[]>("/api/providers"),
  ]);
  if (!settings || !providers) redirect("/entrar");
  return (
    <>
      <BackLink href="/configuracoes" label="Configurações" />
      <EmbeddingsView initial={settings} providers={providers} />
    </>
  );
}
