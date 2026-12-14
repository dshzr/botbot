import { redirect } from "next/navigation";
import { getIdentity, getSetupState } from "@/lib/server-api";

/** Raiz: primeiro acesso → /configurar; sem sessão → /entrar; senão o painel. */
export default async function Home() {
  const setup = await getSetupState();
  if (setup.needsOwner) redirect("/configurar");
  const identity = await getIdentity();
  redirect(identity ? "/atendentes" : "/entrar");
}
