import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { AttendantSummary } from "@/lib/attendants";
import type { Inbox } from "@/lib/inboxes";
import { serverGetJson } from "@/lib/server-api";
import { InboxesView } from "./inboxes-view";

export const metadata: Metadata = { title: "Caixas de Entrada" };

export default async function CaixasDeEntradaPage() {
  const [inboxes, attendants] = await Promise.all([
    serverGetJson<Inbox[]>("/api/inboxes?status=ativa"),
    serverGetJson<AttendantSummary[]>("/api/attendants"),
  ]);
  if (!inboxes || !attendants) redirect("/entrar");
  return <InboxesView initial={inboxes} attendants={attendants} />;
}
