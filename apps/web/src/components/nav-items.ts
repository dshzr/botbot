import {
  FiBookOpen as BookOpenText,
  FiCpu as Bot,
  FiInbox as Inbox,
  FiMessageSquare as MessageSquareText,
  FiMessageSquare as MessagesSquare,
  FiLink as Plug,
  FiSettings as Settings,
  FiStar as Sparkles,
} from "react-icons/fi";

/**
 * Menu do painel, na ordem da barra lateral. `curto` é o rótulo da tab bar do celular.
 * `soDono`: só aparece para o dono da conta (Copiloto, P8-1).
 */
export const NAV_ITEMS = [
  { href: "/copiloto", label: "Copiloto", curto: "Copiloto", icon: Sparkles, soDono: true },
  { href: "/atendentes", label: "Atendentes IA", curto: "Atendentes", icon: Bot },
  { href: "/faq", label: "FAQ de Atendimento", curto: "FAQ", icon: BookOpenText },
  { href: "/modelos", label: "Modelos", curto: "Modelos", icon: MessageSquareText },
  { href: "/caixas-de-entrada", label: "Caixas de Entrada", curto: "Caixas", icon: Inbox },
  { href: "/conectores", label: "Conectores", curto: "Conectores", icon: Plug },
  { href: "/conversas", label: "Conversas", curto: "Conversas", icon: MessagesSquare },
  { href: "/configuracoes", label: "Configurações", curto: "Ajustes", icon: Settings },
] as const;

/** Itens visíveis: sem o Copiloto para quem não é dono. */
export function navItemsFor(isOwner: boolean) {
  return NAV_ITEMS.filter((item) => isOwner || !("soDono" in item && item.soDono));
}

export function isActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
