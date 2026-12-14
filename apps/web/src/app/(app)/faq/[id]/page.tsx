import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { FaqDetail } from "@/components/faq/faq-detail";
import type { FaqEntry, FaqSource, FaqSummary } from "@/lib/faq";
import { serverGetJson, serverGetJsonOrMissing } from "@/lib/server-api";

export const metadata: Metadata = { title: "FAQ" };

export default async function FaqDetailPage(props: PageProps<"/faq/[id]">) {
  const { id } = await props.params;
  const base = `/api/faqs/${encodeURIComponent(id)}`;
  const [faq, entries, sources] = await Promise.all([
    serverGetJsonOrMissing<FaqSummary>(base),
    serverGetJson<FaqEntry[]>(`${base}/entries`),
    serverGetJson<FaqSource[]>(`${base}/sources`),
  ]);
  if (faq.status === "not_found") notFound();
  if (faq.status !== "ok" || !entries || !sources) redirect("/entrar");
  return <FaqDetail key={faq.data.id} faq={faq.data} entries={entries} sources={sources} />;
}
