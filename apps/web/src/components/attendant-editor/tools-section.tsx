"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  FiBookOpen as BookOpenText,
  FiCheckCircle as CircleCheck,
  FiLink as Plug,
  FiUser as UserRound,
} from "react-icons/fi";
import { ToolPicker } from "@/components/connectors/tool-picker";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { apiFetch, errorMessage } from "@/lib/api";
import { type ConnectorToolOption, groupConnectorTools } from "@/lib/connectors";
import { fieldId, ListGroup, SectionHeader, type SectionProps, ToggleRow } from "./shared";

/**
 * Ferramentas: as nativas do Botbot e as dos conectores do workspace
 * (`config.tools.connectorToolIds`).
 */
export function ToolsSection({ draft, update, errors }: SectionProps) {
  const { builtin } = draft.config.tools;
  const selected = draft.config.tools.connectorToolIds;
  const [tools, setTools] = useState<ConnectorToolOption[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<{ tools: ConnectorToolOption[] }>("/api/connectors/tools")
      .then((res) => alive && setTools(res.tools))
      .catch(
        (err) => alive && setFailure(errorMessage(err, "Não consegui carregar os conectores.")),
      );
    return () => {
      alive = false;
    };
  }, []);

  function toggle(id: string, on: boolean) {
    update((d) => {
      const rest = d.config.tools.connectorToolIds.filter((x) => x !== id);
      d.config.tools.connectorToolIds = on ? [...rest, id] : rest;
    }, "tools.connectorToolIds");
  }

  const manage = (
    <Link href="/conectores" className={buttonVariants({ variant: "secondary" })}>
      Abrir Conectores
    </Link>
  );
  const error = errors["tools.connectorToolIds"];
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
          {failure ? (
            <p role="alert" className="text-footnote text-destructive">
              {failure}
            </p>
          ) : tools === null ? (
            <p className="text-footnote text-muted-foreground">Carregando conectores…</p>
          ) : tools.length === 0 ? (
            <EmptyState icon={Plug} title="Nenhum conector para escolher" action={manage}>
              Cadastre uma ferramenta HTTP ou um servidor MCP em Conectores e volte aqui para
              escolher quais este atendente usa.
            </EmptyState>
          ) : (
            <div id={fieldId("tools.connectorToolIds")} tabIndex={-1} className="space-y-3">
              <ToolPicker
                idPrefix="atendente-ferramenta"
                groups={groupConnectorTools(tools).map((g) => ({
                  label: g.label,
                  items: g.items.map((t) => ({
                    key: t.id,
                    title: t.name,
                    description: t.description,
                    badge: t.enabled ? undefined : "Desligada",
                    disabled: !t.enabled && !selected.includes(t.id),
                  })),
                }))}
                selected={selected}
                onToggle={toggle}
              />
              {error ? (
                <p role="alert" className="text-footnote text-destructive">
                  {error}
                </p>
              ) : (
                <p className="text-footnote text-muted-foreground">
                  O atendente só chama as marcadas. Ferramenta desligada no conector não é usada.
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
