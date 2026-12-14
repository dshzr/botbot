import { SeletorTema } from "@/components/seletor-tema";
import { getTema } from "@/lib/server-api";

/** Telas fora do painel (entrar, primeiro acesso): cartão de vidro centrado. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const tema = await getTema();
  return (
    <div className="flex min-h-svh flex-col px-5 py-6">
      <SeletorTema inicial={tema} className="ml-auto w-fit" />
      <main className="flex flex-1 items-center justify-center py-10">{children}</main>
    </div>
  );
}
