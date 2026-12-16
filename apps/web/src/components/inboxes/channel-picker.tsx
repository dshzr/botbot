"use client";

import { cn } from "cn";
import type { IconType as LucideIcon } from "react-icons";
import {
  FiGlobe as Globe,
  FiMessageCircle as MessageCircle,
  FiCode as MessageSquareCode,
} from "react-icons/fi";

export type PickableChannel = "widget" | "pagina_publica" | "whatsapp_qr";

type Option = {
  id: string;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Canal disponível agora; os outros aparecem desabilitados com o selo. */
  channel?: PickableChannel;
  badge?: string;
};

// Os nomes dos serviços só identificam o canal: sem logos de terceiros (R-AI).
const OPTIONS: readonly Option[] = [
  {
    id: "widget",
    label: "Widget",
    description: "Balão de conversa no seu site.",
    icon: MessageSquareCode,
    channel: "widget",
  },
  {
    id: "pagina_publica",
    label: "Página pública",
    description: "Um endereço próprio para conversar.",
    icon: Globe,
    channel: "pagina_publica",
  },
  {
    id: "whatsapp_qr",
    label: "WhatsApp (QR code)",
    description: "Conecte um número lendo o QR code.",
    icon: MessageCircle,
    channel: "whatsapp_qr",
  },
  ...["Instagram", "E-mail", "Telegram", "WhatsApp oficial", "Z-API", "UAZAPI", "Evolution"].map(
    (label): Option => ({
      id: label,
      label,
      description: "",
      icon: MessageCircle,
      badge: "Em breve",
    }),
  ),
];

/** Escolha do canal da caixa nova: Widget, Página pública e WhatsApp ativos; o resto desabilitado. */
export function ChannelPicker({ onPick }: { onPick: (channel: PickableChannel) => void }) {
  return (
    <ul aria-label="Canais" className="grid gap-2 sm:grid-cols-2">
      {OPTIONS.map((o) => {
        const Icon = o.icon;
        const enabled = Boolean(o.channel);
        return (
          <li key={o.id}>
            <button
              type="button"
              disabled={!enabled}
              onClick={() => o.channel && onPick(o.channel)}
              className={cn(
                "flex w-full items-center gap-3 rounded-(--radius-row) p-3.5 text-left transition-all outline-none focus-visible:ring-4 focus-visible:ring-ring/30",
                enabled
                  ? "bg-muted/60 hover:bg-muted"
                  : "cursor-not-allowed bg-muted/30 text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "flex size-9 shrink-0 items-center justify-center rounded-[10px] [&_svg]:size-5",
                  enabled ? "bg-primary text-primary-foreground" : "bg-secondary",
                )}
              >
                <Icon aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body font-semibold">{o.label}</span>
                {o.description ? (
                  <span className="block text-footnote text-muted-foreground">{o.description}</span>
                ) : null}
              </span>
              {o.badge ? (
                <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-xs font-semibold text-muted-foreground">
                  {o.badge}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
