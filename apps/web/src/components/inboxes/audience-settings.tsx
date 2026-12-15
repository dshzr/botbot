"use client";

import { ChoiceList, FormField, Group, TagsInput } from "@/components/attendant-editor/shared";
import { Input } from "@/components/ui/input";
import { AUDIENCE_OPTIONS } from "@/lib/inboxes";
import { normalizePhone } from "@/lib/whatsapp";
import type { ChannelSettingsProps } from "./widget-settings";

/** Números digitados → E.164, sem vazios nem repetidos. */
function phones(values: string[]): string[] {
  return [...new Set(values.map(normalizePhone).filter((v) => v !== ""))];
}

/**
 * WhatsApp: limite de envios por hora, minutos para mensagem atrasada, "Quem o bot atende"
 * (com a lista quando escolhida) e bloqueados. Vai no mesmo "Salvar" da caixa.
 */
export function AudienceSettings({ form, update, errors, disabled }: ChannelSettingsProps) {
  return (
    <>
      <Group label="Envio no WhatsApp">
        <FormField
          path="config.maxSendsPerHour"
          label="Limite de envios por hora"
          description="De 1 a 1.000. No limite, as respostas esperam na fila e a conversa mostra “Aguardando limite de envio”."
          error={errors["config.maxSendsPerHour"]}
        >
          <Input
            id="campo-config-maxSendsPerHour"
            inputMode="numeric"
            value={form.maxSendsPerHour}
            disabled={disabled}
            aria-invalid={errors["config.maxSendsPerHour"] ? true : undefined}
            className="max-w-40"
            onChange={(e) =>
              update((f) => (f.maxSendsPerHour = e.target.value), "config.maxSendsPerHour")
            }
          />
        </FormField>
        <FormField
          path="config.staleReplyMinutes"
          label="Mensagem atrasada (minutos)"
          description="Mensagens mais antigas que isso, como as que chegam com o WhatsApp desconectado, não recebem resposta do bot e vão para “Para responder”. De 1 a 1.440."
          error={errors["config.staleReplyMinutes"]}
        >
          <Input
            id="campo-config-staleReplyMinutes"
            inputMode="numeric"
            value={form.staleReplyMinutes}
            disabled={disabled}
            aria-invalid={errors["config.staleReplyMinutes"] ? true : undefined}
            className="max-w-40"
            onChange={(e) =>
              update((f) => (f.staleReplyMinutes = e.target.value), "config.staleReplyMinutes")
            }
          />
        </FormField>
      </Group>

      <Group
        label="Quem o bot atende"
        footer="Quem fica de fora tem a mensagem gravada, mas a conversa vai direto para a equipe, em “Para responder”."
      >
        <fieldset disabled={disabled} className="contents">
          <ChoiceList
            label="Quem o bot atende"
            value={form.audience}
            onValueChange={(audience) => !disabled && update((f) => (f.audience = audience))}
            options={AUDIENCE_OPTIONS}
          />
        </fieldset>
        {form.audience === "lista" ? (
          <FormField
            path="config.allowList"
            label="Números atendidos"
            description={
              form.allowList.length === 0
                ? "Lista vazia: o bot não responde ninguém. Adicione os números com DDI e DDD."
                : "Com DDI e DDD, como +55 11 98888-7777."
            }
            error={errors["config.allowList"]}
          >
            <TagsInput
              id="campo-config-allowList"
              label="Números atendidos"
              values={form.allowList}
              placeholder="+55 11 98888-7777"
              invalid={Boolean(errors["config.allowList"])}
              disabled={disabled}
              onChange={(values) =>
                update((f) => (f.allowList = phones(values)), "config.allowList")
              }
            />
          </FormField>
        ) : null}
        <FormField
          path="config.blockList"
          label="Bloqueados"
          description="O bot nunca responde estes números, seja qual for a opção acima."
          error={errors["config.blockList"]}
        >
          <TagsInput
            id="campo-config-blockList"
            label="Bloqueados"
            values={form.blockList}
            placeholder="+55 11 98888-7777"
            invalid={Boolean(errors["config.blockList"])}
            disabled={disabled}
            onChange={(values) => update((f) => (f.blockList = phones(values)), "config.blockList")}
          />
        </FormField>
      </Group>
    </>
  );
}
