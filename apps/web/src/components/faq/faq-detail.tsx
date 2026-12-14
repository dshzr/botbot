"use client";

import { useState } from "react";
import { BackLink } from "@/components/back-link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import type { FaqEntry, FaqSource, FaqSummary } from "@/lib/faq";
import { AutolearnTab } from "./autolearn-tab";
import { EntriesTab } from "./entries-tab";
import { SourcesTab } from "./sources-tab";

type TabId = "perguntas" | "fontes";

const TAB_CLASS =
  "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-footnote whitespace-nowrap transition-all outline-none focus-visible:ring-4 focus-visible:ring-ring/30";

export function FaqDetail({
  faq,
  entries,
  sources,
}: {
  faq: FaqSummary;
  entries: FaqEntry[];
  sources: FaqSource[];
}) {
  const [tab, setTab] = useState<TabId>("perguntas");
  const tabs: { id: TabId; label: string }[] = [
    { id: "perguntas", label: "Perguntas e respostas" },
    { id: "fontes", label: "Fontes" },
  ];

  return (
    <>
      <BackLink href="/faq" label="FAQ de Atendimento" />
      <PageHeader title={faq.name} />

      <div
        role="tablist"
        aria-label="Seções do FAQ"
        className="mb-6 inline-flex max-w-full flex-wrap gap-1 rounded-full bg-muted p-[3px]"
      >
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`tab-${t.id}`}
            aria-selected={tab === t.id}
            aria-controls={`painel-${t.id}`}
            onClick={() => setTab(t.id)}
            className={`${TAB_CLASS} ${
              tab === t.id
                ? "bg-white font-semibold text-foreground shadow-[0_3px_8px_rgb(0_0_0/0.12)] dark:bg-[#636366]"
                : "text-foreground/80 hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
        <button
          type="button"
          role="tab"
          disabled
          aria-selected={false}
          className={`${TAB_CLASS} cursor-not-allowed text-muted-foreground`}
        >
          AutoLearn
          <Badge variant="secondary">Em breve</Badge>
        </button>
      </div>

      {/* Os painéis ficam montados para não perder a lista de fontes nem a consulta em curso. */}
      <div
        role="tabpanel"
        id="painel-perguntas"
        aria-labelledby="tab-perguntas"
        hidden={tab !== "perguntas"}
      >
        <EntriesTab faqId={faq.id} initial={entries} />
      </div>
      <div
        role="tabpanel"
        id="painel-fontes"
        aria-labelledby="tab-fontes"
        hidden={tab !== "fontes"}
      >
        <SourcesTab faqId={faq.id} initial={sources} />
      </div>
      <AutolearnTab />
    </>
  );
}
