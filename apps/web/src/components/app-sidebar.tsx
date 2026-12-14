"use client";

import { LogOut, MessageCircle } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { SeletorTema } from "@/components/seletor-tema";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { apiFetch } from "@/lib/api";
import type { Tema } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { isActive, NAV_ITEMS } from "./nav-items";

type Props = {
  tema: Tema;
  user: { name: string; email: string };
  workspaceName: string;
};

async function sair() {
  try {
    await apiFetch("/api/auth/sign-out", { method: "POST", body: {}, redirectOn401: false });
  } finally {
    // Recarrega do zero: nada da sessão anterior fica no cache do cliente.
    window.location.assign("/entrar");
  }
}

function SairButton({ className }: { className?: string }) {
  const [saindo, setSaindo] = useState(false);
  return (
    <Button
      variant="ghost"
      size="sm"
      className={className}
      disabled={saindo}
      onClick={() => {
        setSaindo(true);
        void sair();
      }}
    >
      <LogOut data-icon="inline-start" />
      Sair
    </Button>
  );
}

/** Barra lateral de vidro (desktop): itens em cápsula, conta, aparência e sair no rodapé. */
export function AppSidebar({ tema, user, workspaceName }: Props) {
  const pathname = usePathname();
  return (
    <aside className="hidden md:sticky md:top-0 md:block md:h-svh md:w-(--sidebar-width) md:shrink-0 md:p-3">
      <Sidebar
        collapsible="none"
        className="glass h-full w-full gap-4 rounded-(--radius-panel) px-3 py-5"
      >
        <SidebarHeader className="p-0">
          <Link href="/atendentes" className="flex items-center gap-2.5 px-2">
            <span className="app-icon size-8">
              <MessageCircle className="size-[18px]" strokeWidth={2.5} />
            </span>
            <span className="min-w-0">
              <span className="block text-[15px] leading-tight font-semibold tracking-tight">
                Botbot
              </span>
              <span className="block truncate text-footnote text-muted-foreground">
                {workspaceName}
              </span>
            </span>
          </Link>
        </SidebarHeader>
        <SidebarContent>
          <nav aria-label="Menu principal">
            <SidebarMenu className="gap-0.5">
              {NAV_ITEMS.map((item) => {
                const active = isActive(pathname, item.href);
                return (
                  <SidebarMenuItem key={item.href}>
                    <SidebarMenuButton
                      isActive={active}
                      render={<Link href={item.href} aria-current={active ? "page" : undefined} />}
                    >
                      <item.icon strokeWidth={active ? 2.4 : 2} />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </nav>
        </SidebarContent>
        <SidebarFooter className="gap-3 p-0 px-2">
          <div className="space-y-2">
            <div className="text-footnote text-muted-foreground">Aparência</div>
            <SeletorTema inicial={tema} />
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-border/70 pt-3">
            <div className="min-w-0">
              <div className="truncate text-sm font-medium">{user.name}</div>
              <div className="truncate text-xs text-muted-foreground">{user.email}</div>
            </div>
            <SairButton className="shrink-0 px-2.5" />
          </div>
        </SidebarFooter>
      </Sidebar>
    </aside>
  );
}

/** Tab bar flutuante de vidro (celular), como a do iOS 27. */
export function TabBar() {
  const pathname = usePathname();
  return (
    <nav
      aria-label="Abas"
      className="glass fixed inset-x-3 bottom-4 z-40 mx-auto flex max-w-lg justify-between rounded-full p-1.5 md:hidden"
    >
      {NAV_ITEMS.map((item) => {
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full py-2.5 text-caption font-medium transition-colors sm:py-1.5",
              active ? "bg-sidebar-accent text-primary" : "text-foreground/80",
            )}
          >
            <item.icon className="size-[22px]" strokeWidth={active ? 2.4 : 1.8} />
            {/* Sete abas não cabem com rótulo num iPhone: só ícone abaixo de 640px. */}
            <span className="sr-only max-w-full truncate px-0.5 sm:not-sr-only">{item.curto}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Topo do celular: aparência e sair (a barra lateral some abaixo de `md`). */
export function MobileTopBar({ tema }: { tema: Tema }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3 md:hidden">
      <SairButton className="-ml-2" />
      <SeletorTema inicial={tema} className="w-fit" />
    </div>
  );
}
