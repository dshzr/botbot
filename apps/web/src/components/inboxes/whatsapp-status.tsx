import { Badge } from "@/components/ui/badge";
import type { InboxConfig } from "@/lib/inboxes";
import { formatPhone, statusBadge, whatsappStatus } from "@/lib/whatsapp";

/** Selo do status da conexão do WhatsApp (Conectado, Aguardando leitura…). */
export function WhatsappStatusBadge({ config }: { config: InboxConfig }) {
  const { label, variant } = statusBadge(whatsappStatus(config));
  return (
    <Badge variant={variant} data-testid="whatsapp-status">
      <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </Badge>
  );
}

/**
 * Status da conexão com o número e o nome conectados (quando há) e o motivo da última queda
 * (deslogado pelo celular, banido, QR expirado…).
 */
export function WhatsappStatus({ config }: { config: InboxConfig }) {
  const status = whatsappStatus(config);
  const phone = formatPhone(config.phone);
  const showNumber = status === "conectado" || status === "reconectando";
  return (
    <section aria-label="Status do WhatsApp" className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <WhatsappStatusBadge config={config} />
        {showNumber && phone ? (
          <p className="text-body">
            <span className="font-semibold tabular-nums">{phone}</span>
            {config.displayName ? (
              <span className="text-muted-foreground"> · {config.displayName}</span>
            ) : null}
          </p>
        ) : null}
      </div>
      {config.statusReason ? (
        <p
          role={status === "banido" ? "alert" : "status"}
          className={
            status === "banido"
              ? "text-footnote text-destructive-strong"
              : "text-footnote text-muted-foreground"
          }
        >
          {config.statusReason}
        </p>
      ) : null}
    </section>
  );
}
