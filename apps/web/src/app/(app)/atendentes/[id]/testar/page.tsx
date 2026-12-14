import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Playground } from "@/components/playground/chat";
import type { AttendantDetail, AttendantSummary } from "@/lib/attendants";
import type { Provider } from "@/lib/providers";
import { serverGetJson, serverGetJsonOrMissing } from "@/lib/server-api";

export const metadata: Metadata = { title: "Testar atendente" };

export default async function TestarAtendentePage(props: PageProps<"/atendentes/[id]/testar">) {
  const { id } = await props.params;
  const [detail, attendants, providers] = await Promise.all([
    serverGetJsonOrMissing<AttendantDetail>(`/api/attendants/${encodeURIComponent(id)}`),
    serverGetJson<AttendantSummary[]>("/api/attendants"),
    serverGetJson<Provider[]>("/api/providers"),
  ]);
  if (detail.status === "not_found") notFound();
  if (detail.status !== "ok" || !attendants || !providers) redirect("/entrar");
  // A conversa vive só no estado da página: a `key` zera tudo ao trocar de atendente.
  return (
    <Playground
      key={detail.data.id}
      attendant={detail.data}
      attendants={attendants}
      providers={providers}
    />
  );
}
