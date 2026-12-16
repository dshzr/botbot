import type { IconType as LucideIcon } from "react-icons";
import { EmptyState } from "./empty-state";
import { PageHeader } from "./page-header";

/** Página de um item do menu que chega num plano futuro. */
export function ComingSoon({
  icon,
  title,
  subtitle,
}: {
  icon: LucideIcon;
  title: string;
  subtitle: string;
}) {
  return (
    <>
      <PageHeader title={title} subtitle={subtitle} />
      <EmptyState icon={icon} title="Disponível em breve">
        Esta parte do painel ainda está sendo construída.
      </EmptyState>
    </>
  );
}
