"use client";

import { Cpu, Pencil, Plus, Trash2, Zap } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { SubscriptionCard } from "@/components/providers/subscription-card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import {
  isSubscriptionKind,
  kindLabel,
  type Provider,
  SUBSCRIPTIONS,
  subscriptionFor,
} from "@/lib/providers";
import { ProviderForm } from "./provider-form";

const STATUS = {
  ok: { label: "Conectado", variant: "ok" },
  error: { label: "Com erro", variant: "destructive" },
  unknown: { label: "Não testado", variant: "secondary" },
} as const;

function statusOf(p: Provider) {
  return STATUS[p.status as keyof typeof STATUS] ?? STATUS.unknown;
}

export function ProvidersView({ providers: all }: { providers: Provider[] }) {
  // Assinaturas ficam nos cartões; a tabela mostra só os provedores com chave.
  const providers = all.filter((p) => !isSubscriptionKind(p.kind));
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Provider | null>(null);
  const [editing, setEditing] = useState<Provider | null>(null);

  async function test(p: Provider) {
    setTesting(p.id);
    try {
      const res = await apiFetch<{ ok: boolean; error?: string }>(`/api/providers/${p.id}/test`, {
        method: "POST",
        body: {},
      });
      if (res.ok) toast.success(`${p.name}: conexão funcionando`);
      else toast.error(`${p.name}: falhou`, { description: res.error ?? undefined });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(null);
      router.refresh();
    }
  }

  async function remove(p: Provider) {
    try {
      await apiFetch(`/api/providers/${p.id}`, { method: "DELETE" });
      toast.success("Provedor excluído");
      setRemoving(null);
      router.refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  const addButton = (
    <Button onClick={() => setAdding(true)}>
      <Plus data-icon="inline-start" />
      Adicionar provedor
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Provedores de IA"
        subtitle="As chaves ficam criptografadas; aqui você só vê os 4 últimos caracteres."
        action={providers.length > 0 ? addButton : undefined}
      />

      <div className="mb-8 grid gap-4 sm:grid-cols-2">
        {SUBSCRIPTIONS.map((sub) => (
          <SubscriptionCard
            key={sub.param}
            subscription={sub}
            provider={subscriptionFor(all, sub.param)}
          />
        ))}
      </div>

      <h2 className="mb-3 text-[17px] font-semibold">Chaves de API</h2>

      {providers.length === 0 ? (
        <EmptyState icon={Cpu} title="Nenhum provedor ainda" action={addButton}>
          Adicione a chave de um provedor para os atendentes poderem responder.
        </EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-5">Nome</TableHead>
              <TableHead>Tipo</TableHead>
              <TableHead>Chave</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="pr-5 text-right">
                <span className="sr-only">Ações</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {providers.map((p) => (
              <TableRow key={p.id}>
                <TableCell className="pl-5 font-medium">
                  {p.name}
                  {p.baseUrl ? (
                    <span className="block max-w-56 truncate text-footnote font-normal text-muted-foreground">
                      {p.baseUrl}
                    </span>
                  ) : null}
                </TableCell>
                <TableCell className="text-muted-foreground">{kindLabel(p.kind)}</TableCell>
                <TableCell className="font-mono text-sm tracking-wide">
                  {p.secretPreview ?? <span className="text-muted-foreground">sem chave</span>}
                </TableCell>
                <TableCell>
                  <Badge
                    variant={statusOf(p).variant}
                    title={p.status === "error" ? (p.lastError ?? undefined) : undefined}
                  >
                    {statusOf(p).label}
                  </Badge>
                </TableCell>
                <TableCell className="pr-5 text-right">
                  <div className="flex justify-end gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={testing === p.id}
                      onClick={() => void test(p)}
                    >
                      <Zap data-icon="inline-start" />
                      {testing === p.id ? "Testando…" : "Testar"}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => setEditing(p)}>
                      <Pencil data-icon="inline-start" />
                      Editar
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive hover:bg-destructive-soft"
                      aria-label={`Excluir ${p.name}`}
                      onClick={() => setRemoving(p)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={adding} onOpenChange={setAdding}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Adicionar provedor</DialogTitle>
            <DialogDescription>
              A chave é guardada criptografada e nunca volta para o navegador.
            </DialogDescription>
          </DialogHeader>
          <ProviderForm
            onSaved={(p) => {
              toast.success(`${p.name} adicionado`);
              setAdding(false);
              router.refresh();
            }}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Editar provedor</DialogTitle>
            <DialogDescription>
              A chave atual não é mostrada. Deixe o campo vazio para mantê-la.
            </DialogDescription>
          </DialogHeader>
          {editing ? (
            <ProviderForm
              key={editing.id}
              provider={editing}
              onSaved={(p) => {
                toast.success(`${p.name} atualizado`);
                setEditing(null);
                router.refresh();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Excluir {removing?.name}?</DialogTitle>
            <DialogDescription>
              A chave é apagada. Atendentes que usam este provedor deixam de responder até você
              escolher outro.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
            <Button variant="destructive" onClick={() => removing && void remove(removing)}>
              Excluir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
