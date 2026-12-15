import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ConversationPage, QuickReply } from "@/lib/conversations";
import { serverGetJson } from "@/lib/server-api";
import { ConversationsView } from "./conversations-view";

export const metadata: Metadata = { title: "Conversas" };

const UUID = /^[0-9a-f-]{36}$/;

type Props = { searchParams: Promise<{ c?: string | string[] }> };

/** Conversas: "Para responder" já carregada no servidor; `?c=<id>` abre uma conversa. */
export default async function ConversasPage({ searchParams }: Props) {
  const [page, quickReplies, params] = await Promise.all([
    serverGetJson<ConversationPage>("/api/conversations?filter=humano"),
    serverGetJson<QuickReply[]>("/api/quick-replies"),
    searchParams,
  ]);
  if (!page || !quickReplies) redirect("/entrar");
  const c = typeof params.c === "string" && UUID.test(params.c) ? params.c : null;
  return <ConversationsView initial={page} initialSelected={c} quickReplies={quickReplies} />;
}
