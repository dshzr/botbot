import type { Metadata } from "next";
import { QuickRepliesView } from "@/components/quick-replies/quick-replies-view";

export const metadata: Metadata = { title: "Modelos" };

export default function ModelosPage() {
  return <QuickRepliesView />;
}
