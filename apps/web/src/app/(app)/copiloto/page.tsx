import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import type { Provider } from "@/lib/providers";
import { getCopilotStatus, serverGetJson } from "@/lib/server-api";
import { CopilotView } from "./copilot-view";

export const metadata: Metadata = { title: "Copiloto" };

const UUID = /^[0-9a-f-]{36}$/;

type Props = { searchParams: Promise<{ c?: string | string[] }> };

/** Copiloto (Plano 8): só o dono; para os outros papéis a aba nem existe (P8-1). */
export default async function CopilotoPage({ searchParams }: Props) {
  const [status, providers, params] = await Promise.all([
    getCopilotStatus(),
    serverGetJson<Provider[]>("/api/providers"),
    searchParams,
  ]);
  if (status === "unauthorized" || !providers) redirect("/entrar");
  if (status === "forbidden") notFound();
  const c = typeof params.c === "string" && UUID.test(params.c) ? params.c : null;
  return <CopilotView initialStatus={status} initialSelected={c} providers={providers} />;
}
