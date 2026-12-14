import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { AttendantSummary } from "@/lib/attendants";
import type { Provider } from "@/lib/providers";
import { serverGetJson } from "@/lib/server-api";
import { AttendantsView } from "./attendants-view";

export const metadata: Metadata = { title: "Atendentes IA" };

export default async function AtendentesPage() {
  const [attendants, providers] = await Promise.all([
    serverGetJson<AttendantSummary[]>("/api/attendants"),
    serverGetJson<Provider[]>("/api/providers"),
  ]);
  if (!attendants || !providers) redirect("/entrar");
  return <AttendantsView initial={attendants} hasProviders={providers.length > 0} />;
}
