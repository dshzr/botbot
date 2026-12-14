"use client";

import { BookOpenText, CircleCheck, Plug, UserRound } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { fieldId, ListGroup, SectionHeader, type SectionProps, ToggleRow } from "./shared";

/** Ferramentas: as nativas do Botbot (campos reais) e, depois, os conectores do workspace. */
export function ToolsSection({ draft, update }: SectionProps) {
  const { builtin } = draft.config.tools;
  return (
    <>
      <SectionHeader title="Ferramentas">
        O que o atendente pode fazer além de responder com texto.
      </SectionHeader>
      <div className="space-y-8">
        <ListGroup label="Do Botbot">
          <ToggleRow
            id={fieldId("tools.builtin.searchFaq")}
            icon={<BookOpenText />}
            title="Buscar no FAQ"
            description="Procura nos FAQs além dos trechos que já vêm em cada mensagem."
            checked={builtin.searchFaq}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.tools.builtin.searchFaq = on;
              })
            }
          />
          <ToggleRow
            id={fieldId("tools.builtin.handoff")}
            icon={<UserRound />}
            title="Passar para humano"
            description="Entrega a conversa para a equipe quando não souber ou o contato pedir."
            checked={builtin.handoff}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.tools.builtin.handoff = on;
              })
            }
          />
          <ToggleRow
            id={fieldId("tools.builtin.closeConversation")}
            icon={<CircleCheck />}
            title="Encerrar conversa"
            description="Fecha a conversa quando o assunto foi resolvido."
            checked={builtin.closeConversation}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.tools.builtin.closeConversation = on;
              })
            }
          />
        </ListGroup>

        <section className="space-y-2">
          <h3 className="section-label">Conectores</h3>
          <EmptyState icon={Plug} title="Nenhum conector para escolher">
            Ferramentas HTTP e servidores MCP cadastrados em Conectores aparecem aqui, para você
            escolher quais este atendente usa. Chega numa próxima etapa.
          </EmptyState>
        </section>
      </div>
    </>
  );
}
