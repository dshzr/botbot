import { redirect } from "next/navigation";
import { AppSidebar, MobileTopBar, TabBar } from "@/components/app-sidebar";
import { RealtimeProvider } from "@/components/realtime";
import { TimeZoneProvider } from "@/components/time-zone";
import { SidebarProvider } from "@/components/ui/sidebar";
import { BROWSER_API_URL, getCopilotStatus, getIdentity, getTema } from "@/lib/server-api";

/** Painel: exige sessão (sem ela, /entrar). Barra lateral no desktop, tab bar no celular. */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const identity = await getIdentity();
  if (!identity) redirect("/entrar");
  const tema = await getTema();
  // Só o dono vê o Copiloto (a rota responde 403 aos outros papéis).
  const isOwner = await getCopilotStatus()
    .then((s) => typeof s === "object")
    .catch(() => false);
  return (
    <RealtimeProvider apiBase={BROWSER_API_URL}>
      <SidebarProvider>
        <AppSidebar
          tema={tema}
          isOwner={isOwner}
          user={identity.user}
          workspaceName={identity.workspace.name}
        />
        <main className="min-w-0 flex-1">
          <div className="mx-auto w-full max-w-(--page-max-width) px-5 pt-4 pb-28 md:px-10 md:pt-12 md:pb-12">
            <MobileTopBar tema={tema} />
            <TimeZoneProvider timeZone={identity.workspace.timezone}>{children}</TimeZoneProvider>
          </div>
        </main>
        <TabBar isOwner={isOwner} />
      </SidebarProvider>
    </RealtimeProvider>
  );
}
