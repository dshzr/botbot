import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { InboxDetail } from "@/components/inboxes/inbox-detail";
import type { AttendantSummary } from "@/lib/attendants";
import type { Inbox } from "@/lib/inboxes";
import { serverGetJson, serverGetJsonOrMissing } from "@/lib/server-api";

export const metadata: Metadata = { title: "Caixa de entrada" };

export default async function CaixaDeEntradaPage(props: PageProps<"/caixas-de-entrada/[id]">) {
  const { id } = await props.params;
  const [inbox, attendants] = await Promise.all([
    serverGetJsonOrMissing<Inbox>(`/api/inboxes/${encodeURIComponent(id)}`),
    serverGetJson<AttendantSummary[]>("/api/attendants"),
  ]);
  if (inbox.status === "not_found") notFound();
  if (inbox.status !== "ok" || !attendants) redirect("/entrar");
  return <InboxDetail key={inbox.data.id} initial={inbox.data} attendants={attendants} />;
}
