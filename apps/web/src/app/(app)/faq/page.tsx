import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { FaqSummary } from "@/lib/faq";
import { serverGetJson } from "@/lib/server-api";
import { FaqsView } from "./faqs-view";

export const metadata: Metadata = { title: "FAQ de Atendimento" };

export default async function FaqPage() {
  const faqs = await serverGetJson<FaqSummary[]>("/api/faqs");
  if (!faqs) redirect("/entrar");
  return <FaqsView initial={faqs} />;
}
