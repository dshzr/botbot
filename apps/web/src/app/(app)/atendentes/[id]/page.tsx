import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AttendantEditor } from "@/components/attendant-editor/editor";
import type { AttendantDetail } from "@/lib/attendants";
import type { Provider } from "@/lib/providers";
import { getIdentity, serverGetJson, serverGetJsonOrMissing } from "@/lib/server-api";

export const metadata: Metadata = { title: "Editar atendente" };

export default async function AtendentePage(props: PageProps<"/atendentes/[id]">) {
  const { id } = await props.params;
  const [detail, providers, identity] = await Promise.all([
    serverGetJsonOrMissing<AttendantDetail>(`/api/attendants/${encodeURIComponent(id)}`),
    serverGetJson<Provider[]>("/api/providers"),
    getIdentity(),
  ]);
  if (detail.status === "not_found") notFound();
  if (detail.status !== "ok" || !providers || !identity) redirect("/entrar");
  return (
    <AttendantEditor
      key={detail.data.id}
      initial={detail.data}
      providers={providers}
      owner={identity.user}
    />
  );
}
