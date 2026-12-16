"use client";

import { useEffect, useState } from "react";
import { FiPower as Power } from "react-icons/fi";
import { AttendantAvatar } from "@/components/attendant-avatar";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";
import { isHttpUrl } from "./draft";
import {
  FormField,
  fieldId,
  Group,
  ListGroup,
  SectionHeader,
  type SectionProps,
  ToggleRow,
} from "./shared";

const TONES = [
  { value: "formal", label: "Formal" },
  { value: "neutro", label: "Neutro" },
  { value: "descontraido", label: "Descontraído" },
] as const;

const LANGUAGES = [
  { value: "pt-BR", label: "Português (Brasil)" },
  { value: "en", label: "Inglês" },
  { value: "es", label: "Espanhol" },
];

const PREVIEW_DEBOUNCE_MS = 400;

const previewOf = (raw: string) => (isHttpUrl(raw.trim()) ? raw.trim() : null);

/**
 * Prévia da foto: só com um endereço http(s) válido e depois de uma pausa na digitação.
 * Sem isso, cada tecla viraria um <img src> (ex.: "h" → GET /atendentes/h com o cookie, ou
 * pedidos a hosts quaisquer no meio da digitação).
 */
function useAvatarPreview(raw: string): string | null {
  const [preview, setPreview] = useState(() => previewOf(raw));
  useEffect(() => {
    const timer = setTimeout(() => setPreview(previewOf(raw)), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [raw]);
  return preview;
}

/** Prompt: identidade (nome, foto, status), instruções, tom, idioma e mensagens fixas. */
export function PromptSection({ draft, update, errors }: SectionProps) {
  const { prompt } = draft.config;
  const avatarPreview = useAvatarPreview(draft.avatarUrl);
  const languages = LANGUAGES.some((l) => l.value === prompt.language)
    ? LANGUAGES
    : [...LANGUAGES, { value: prompt.language, label: prompt.language }];

  return (
    <>
      <SectionHeader title="Prompt">
        Quem o atendente é e como ele fala com seus clientes.
      </SectionHeader>
      <div className="space-y-8">
        <Group label="Identidade">
          <FormField path="name" label="Nome" error={errors.name}>
            <Input
              id={fieldId("name")}
              value={draft.name}
              maxLength={100}
              aria-invalid={errors.name ? true : undefined}
              onChange={(e) => {
                const v = e.target.value;
                update((d) => {
                  d.name = v;
                }, "name");
              }}
            />
          </FormField>
          <FormField
            path="avatarUrl"
            label="Foto (endereço da imagem)"
            description="Opcional. Sem foto, o avatar mostra as iniciais."
            error={errors.avatarUrl}
          >
            <div className="flex items-center gap-3">
              <AttendantAvatar name={draft.name} avatarUrl={avatarPreview} className="size-10" />
              <Input
                id={fieldId("avatarUrl")}
                type="url"
                inputMode="url"
                placeholder="https://…"
                value={draft.avatarUrl}
                maxLength={2000}
                aria-invalid={errors.avatarUrl ? true : undefined}
                onChange={(e) => {
                  const v = e.target.value;
                  update((d) => {
                    d.avatarUrl = v;
                  }, "avatarUrl");
                }}
              />
            </div>
          </FormField>
        </Group>

        <ListGroup footer="Pausado, o atendente não responde em nenhum canal; as conversas ficam com a equipe.">
          <ToggleRow
            id={fieldId("status")}
            icon={<Power />}
            title="Atendente ativo"
            checked={draft.status === "active"}
            onCheckedChange={(on) =>
              update((d) => {
                d.status = on ? "active" : "paused";
              })
            }
          />
        </ListGroup>

        <Group label="Comportamento">
          <FormField
            path="prompt.instructions"
            label="Instruções"
            description="O que ele faz, o que pode e o que não pode dizer. O Botbot acrescenta as regras fixas: não inventar, usar as ferramentas e chamar uma pessoa quando precisar."
            error={errors["prompt.instructions"]}
          >
            <Textarea
              id={fieldId("prompt.instructions")}
              value={prompt.instructions}
              className="min-h-56"
              aria-invalid={errors["prompt.instructions"] ? true : undefined}
              onChange={(e) => {
                const v = e.target.value;
                update((d) => {
                  d.config.prompt.instructions = v;
                }, "prompt.instructions");
              }}
            />
          </FormField>
          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-2">
              <span id="rotulo-tom" className="block text-body font-medium">
                Tom
              </span>
              <Segmented
                aria-labelledby="rotulo-tom"
                className="flex w-full"
                value={prompt.tone}
                onValueChange={(tone) =>
                  update((d) => {
                    d.config.prompt.tone = tone;
                  })
                }
                options={TONES}
              />
            </div>
            <FormField path="prompt.language" label="Idioma" error={errors["prompt.language"]}>
              <NativeSelect
                id={fieldId("prompt.language")}
                value={prompt.language}
                onChange={(e) => {
                  const v = e.target.value;
                  update((d) => {
                    d.config.prompt.language = v;
                  }, "prompt.language");
                }}
              >
                {languages.map((l) => (
                  <NativeSelectOption key={l.value} value={l.value}>
                    {l.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
          </div>
        </Group>

        <Group label="Mensagens">
          <FormField
            path="prompt.welcomeMessage"
            label="Boas-vindas"
            description="Opcional. Enviada no começo de uma conversa nova."
            error={errors["prompt.welcomeMessage"]}
          >
            <Textarea
              id={fieldId("prompt.welcomeMessage")}
              className="min-h-20"
              placeholder="Olá! Como posso ajudar?"
              value={prompt.welcomeMessage ?? ""}
              onChange={(e) => {
                const v = e.target.value;
                update((d) => {
                  d.config.prompt.welcomeMessage = v;
                }, "prompt.welcomeMessage");
              }}
            />
          </FormField>
          <FormField
            path="prompt.unknownAnswerMessage"
            label="Quando não souber responder"
            description="Usada também quando o modelo falha; depois dela, a conversa vai para uma pessoa."
            error={errors["prompt.unknownAnswerMessage"]}
          >
            <Textarea
              id={fieldId("prompt.unknownAnswerMessage")}
              className="min-h-20"
              value={prompt.unknownAnswerMessage}
              aria-invalid={errors["prompt.unknownAnswerMessage"] ? true : undefined}
              onChange={(e) => {
                const v = e.target.value;
                update((d) => {
                  d.config.prompt.unknownAnswerMessage = v;
                }, "prompt.unknownAnswerMessage");
              }}
            />
          </FormField>
        </Group>
      </div>
    </>
  );
}
