import {
  BookOpenText,
  Bot,
  Inbox,
  MessageSquareText,
  MessagesSquare,
  Plug,
  Settings,
} from "lucide-react";

/** Menu do painel, na ordem da barra lateral. `curto` é o rótulo da tab bar do celular. */
export const NAV_ITEMS = [
  { href: "/atendentes", label: "Atendentes IA", curto: "Atendentes", icon: Bot },
  { href: "/faq", label: "FAQ de Atendimento", curto: "FAQ", icon: BookOpenText },
  { href: "/modelos", label: "Modelos", curto: "Modelos", icon: MessageSquareText },
  { href: "/caixas-de-entrada", label: "Caixas de Entrada", curto: "Caixas", icon: Inbox },
  { href: "/conectores", label: "Conectores", curto: "Conectores", icon: Plug },
  { href: "/conversas", label: "Conversas", curto: "Conversas", icon: MessagesSquare },
  { href: "/configuracoes", label: "Configurações", curto: "Ajustes", icon: Settings },
] as const;

export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
