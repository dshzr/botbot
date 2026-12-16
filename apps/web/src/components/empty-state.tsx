import type { ReactNode } from "react";
import type { IconType as LucideIcon } from "react-icons";

/** Estado vazio centrado num cartão: ícone azul, título e texto de apoio. */
export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center rounded-(--radius-card) bg-card px-6 py-14 text-center shadow-(--surface-shadow)">
      <span className="mb-4 flex size-14 items-center justify-center rounded-[16px] bg-info-soft text-primary">
        <Icon className="size-7" strokeWidth={2} />
      </span>
      <h2 className="text-title font-semibold tracking-tight">{title}</h2>
      {children ? (
        <div className="mt-1.5 max-w-sm text-body text-muted-foreground">{children}</div>
      ) : null}
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}
