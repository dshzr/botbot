"use client";

import { FiVolume2 as AudioLines, FiImage as Image } from "react-icons/fi";
import {
  ChoiceList,
  fieldId,
  ListGroup,
  SectionHeader,
  type SectionProps,
  ToggleRow,
} from "./shared";

/** Multimodal: imagens, áudios e documentos que o contato manda. */
export function MultimodalSection({ draft, update }: SectionProps) {
  const { multimodal } = draft.config;
  return (
    <>
      <SectionHeader title="Multimodal">
        O que fazer quando o contato manda algo além de texto.
      </SectionHeader>
      <div className="space-y-8">
        <ListGroup label="Mídia">
          <ToggleRow
            id={fieldId("multimodal.images")}
            icon={<Image />}
            title="Aceitar imagens"
            description="Manda a imagem ao modelo quando ele enxerga (veja “Visão” na seção Modelo)."
            checked={multimodal.images}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.multimodal.images = on;
              })
            }
          />
          <ToggleRow
            id={fieldId("multimodal.audioTranscription")}
            icon={<AudioLines />}
            title="Transcrever áudios"
            description="Converte o áudio em texto antes de responder. O serviço de transcrição chega numa próxima etapa."
            checked={multimodal.audioTranscription}
            onCheckedChange={(on) =>
              update((d) => {
                d.config.multimodal.audioTranscription = on;
              })
            }
          />
        </ListGroup>

        <section className="space-y-2">
          <h3 className="section-label">Documentos recebidos</h3>
          <ChoiceList
            label="Documentos recebidos"
            value={multimodal.documents}
            onValueChange={(documents) =>
              update((d) => {
                d.config.multimodal.documents = documents;
              })
            }
            options={[
              {
                value: "ignore",
                title: "Ignorar",
                description: "Responde só ao texto da mensagem.",
              },
              {
                value: "acknowledge",
                title: "Avisar que recebeu",
                description: "Diz que recebeu o arquivo, sem ler o conteúdo.",
              },
            ]}
          />
        </section>
      </div>
    </>
  );
}
