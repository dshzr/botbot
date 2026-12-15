"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useTimeZone } from "@/components/time-zone";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/attendants";
import { type Contact, conversationError } from "@/lib/conversations";
import { CHANNEL_LABEL, type InboxChannel } from "@/lib/inboxes";

const MAX_NAME = 120;
const MAX_NOTES = 2000;

/** Ficha do contato: nome e notas editáveis; telefone, canal e datas só para consulta. */
export function ContactSheet({
  open,
  onOpenChange,
  contact,
  channel,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact: Contact;
  channel: InboxChannel | null;
  onSaved: (contact: Contact) => void;
}) {
  const timeZone = useTimeZone();
  const [name, setName] = useState(contact.name ?? "");
  const [notes, setNotes] = useState(contact.notes ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setName(contact.name ?? "");
      setNotes(contact.notes ?? "");
    }
  }, [open, contact]);

  const dirty = name.trim() !== (contact.name ?? "") || notes !== (contact.notes ?? "");

  async function save() {
    setSaving(true);
    try {
      const updated = await apiFetch<Partial<Contact>>(`/api/contacts/${contact.id}`, {
        method: "PATCH",
        body: { name: name.trim() === "" ? null : name.trim(), notes },
      });
      onSaved({
        ...contact,
        ...updated,
        name: updated.name ?? null,
        notes: updated.notes ?? notes,
      });
      toast.success("Contato salvo");
    } catch (err) {
      toast.error(conversationError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="glass-strong w-full gap-0 sm:max-w-md">
        <SheetHeader className="px-5 pt-5">
          <SheetTitle className="text-title font-semibold">Ficha do contato</SheetTitle>
          <SheetDescription>
            O nome aparece nas respostas rápidas com {"{{nome}}"}.
          </SheetDescription>
        </SheetHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="space-y-5 overflow-y-auto px-5 py-4">
            <div className="space-y-2">
              <Label htmlFor="contato-nome">Nome</Label>
              <Input
                id="contato-nome"
                value={name}
                maxLength={MAX_NAME}
                placeholder="Visitante"
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="contato-notas">Notas</Label>
              <Textarea
                id="contato-notas"
                value={notes}
                maxLength={MAX_NOTES}
                rows={5}
                placeholder="Só a equipe vê."
                onChange={(e) => setNotes(e.target.value)}
              />
              <p className="text-right text-caption text-muted-foreground tabular-nums">
                {notes.length}/{MAX_NOTES}
              </p>
            </div>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-body">
              <dt className="text-muted-foreground">Telefone</dt>
              <dd>{contact.phone ?? "—"}</dd>
              <dt className="text-muted-foreground">Canal</dt>
              <dd>{channel ? CHANNEL_LABEL[channel] : "—"}</dd>
              <dt className="text-muted-foreground">Primeira interação</dt>
              <dd>{formatDateTime(contact.firstSeenAt, timeZone)}</dd>
              <dt className="text-muted-foreground">Última interação</dt>
              <dd>{formatDateTime(contact.lastSeenAt, timeZone)}</dd>
            </dl>
          </div>
          <SheetFooter className="flex-row justify-end px-5 pb-5">
            <Button type="submit" disabled={!dirty || saving}>
              {saving ? "Salvando…" : "Salvar"}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
