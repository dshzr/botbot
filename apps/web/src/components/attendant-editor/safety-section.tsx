"use client";

import { FiUserCheck as Hand, FiInfo as Info, FiServer as ServerCrash } from "react-icons/fi";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  FormField,
  fieldId,
  Group,
  ListGroup,
  SectionHeader,
  type SectionProps,
  TagsInput,
  ToggleRow,
} from "./shared";

/** Segurança: limite por contato, quando passar para humano e assuntos proibidos. */
export function SafetySection({ draft, update, errors }: SectionProps) {
  const { safety } = draft.config;
  const numberValue = (n: number) => (Number.isNaN(n) ? "" : n);

  return (
    <>
      <SectionHeader title="Segurança">
        Limites e o momento de chamar uma pessoa. O horário de atendimento fica na caixa de entrada.
      </SectionHeader>
      <p
        role="note"
        className="mb-6 flex gap-2.5 rounded-(--radius-card) bg-muted/60 px-4 py-3 text-footnote text-muted-foreground"
      >
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>
          Passar para humano (pedido do contato, palavras-chave, respostas “não sei”, falha de
          ferramenta) e o limite por hora valem nas conversas dos canais, que chegam num próximo
          plano. A janela de teste não simula essas regras.
        </span>
      </p>
      <div className="space-y-8">
        <Group label="Limites">
          <FormField
            path="safety.maxMessagesPerContactPerHour"
            label="Mensagens por contato a cada hora"
            description="Passando disso, o atendente para de responder aquele contato até a hora virar."
            error={errors["safety.maxMessagesPerContactPerHour"]}
          >
            <Input
              id={fieldId("safety.maxMessagesPerContactPerHour")}
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              className="sm:max-w-40"
              value={numberValue(safety.maxMessagesPerContactPerHour)}
              aria-invalid={errors["safety.maxMessagesPerContactPerHour"] ? true : undefined}
              onChange={(e) => {
                const v = e.target.valueAsNumber;
                update((d) => {
                  d.config.safety.maxMessagesPerContactPerHour = v;
                }, "safety.maxMessagesPerContactPerHour");
              }}
            />
          </FormField>
        </Group>

        <ListGroup label="Passar para humano">
          <ToggleRow
            id={fieldId("safety.handoff.onExplicitRequest")}
            icon={<Hand />}
            title="Quando o contato pedir"
            description="“Quero falar com uma pessoa”, “atendente”…"
            checked={safety.handoff.onExplicitRequest}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.safety.handoff.onExplicitRequest = on;
              })
            }
          />
          <ToggleRow
            id={fieldId("safety.handoff.onToolFailure")}
            icon={<ServerCrash />}
            title="Quando uma ferramenta falhar"
            checked={safety.handoff.onToolFailure}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.safety.handoff.onToolFailure = on;
              })
            }
          />
        </ListGroup>

        <Group>
          <FormField
            path="safety.handoff.afterUnknownAnswers"
            label="Depois de quantas respostas “não sei”"
            description="De 1 a 10 seguidas na mesma conversa."
            error={errors["safety.handoff.afterUnknownAnswers"]}
          >
            <Input
              id={fieldId("safety.handoff.afterUnknownAnswers")}
              type="number"
              inputMode="numeric"
              min={1}
              max={10}
              step={1}
              className="sm:max-w-40"
              value={numberValue(safety.handoff.afterUnknownAnswers)}
              aria-invalid={errors["safety.handoff.afterUnknownAnswers"] ? true : undefined}
              onChange={(e) => {
                const v = e.target.valueAsNumber;
                update((d) => {
                  d.config.safety.handoff.afterUnknownAnswers = v;
                }, "safety.handoff.afterUnknownAnswers");
              }}
            />
          </FormField>
          <FormField
            path="safety.handoff.keywords"
            label="Palavras-chave"
            description="Se a mensagem do contato tiver uma delas, a conversa vai para a equipe."
            error={errors["safety.handoff.keywords"]}
          >
            <TagsInput
              id={fieldId("safety.handoff.keywords")}
              label="Palavra-chave"
              placeholder="Ex.: reclamação"
              values={safety.handoff.keywords}
              invalid={Boolean(errors["safety.handoff.keywords"])}
              onChange={(values) =>
                update((d) => {
                  d.config.safety.handoff.keywords = values;
                }, "safety.handoff.keywords")
              }
            />
          </FormField>
        </Group>

        <Group label="Assuntos proibidos">
          <FormField
            path="safety.forbiddenTopics"
            label="Assuntos"
            description="O atendente se recusa a falar sobre eles."
            error={errors["safety.forbiddenTopics"]}
          >
            <TagsInput
              id={fieldId("safety.forbiddenTopics")}
              label="Assunto"
              placeholder="Ex.: política"
              values={safety.forbiddenTopics}
              invalid={Boolean(errors["safety.forbiddenTopics"])}
              onChange={(values) =>
                update((d) => {
                  d.config.safety.forbiddenTopics = values;
                }, "safety.forbiddenTopics")
              }
            />
          </FormField>
        </Group>

        <Group label="Despedida">
          <FormField
            path="safety.farewellMessage"
            label="Mensagem ao encerrar a conversa"
            description="Opcional."
            error={errors["safety.farewellMessage"]}
          >
            <Textarea
              id={fieldId("safety.farewellMessage")}
              className="min-h-20"
              placeholder="Obrigado pelo contato!"
              value={safety.farewellMessage ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                update((d) => {
                  d.config.safety.farewellMessage = v;
                }, "safety.farewellMessage");
              }}
            />
          </FormField>
        </Group>
      </div>
    </>
  );
}
