"use client";

import { useEffect, useState } from "react";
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
import { ApiError, apiFetch } from "@/lib/api";
import { type QuickReply, quickReplyFailure } from "@/lib/quick-replies";

/** Confirmação de exclusão. 404 conta como excluída (alguém já tirou da lista). */
export function DeleteQuickReplyDialog({
  target,
  onOpenChange,
  onDeleted,
}: {
  target: QuickReply | null;
  onOpenChange: (open: boolean) => void;
  onDeleted: (id: string) => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setDeleting(false);
    setError(null);
  }, [target]);

  async function remove() {
    if (!target || deleting) return;
    setDeleting(true);
    setError(null);
    try {
      await apiFetch(`/api/quick-replies/${target.id}`, { method: "DELETE" });
      onDeleted(target.id);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        onDeleted(target.id);
        onOpenChange(false);
        return;
      }
      setError(quickReplyFailure(err).message);
      setDeleting(false);
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Excluir /{target?.shortcut}?</DialogTitle>
          <DialogDescription>
            “{target?.title}” sai do menu “/” das conversas. As mensagens já enviadas não mudam.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-body text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="secondary" />}>Cancelar</DialogClose>
          <Button variant="destructive" disabled={deleting} onClick={() => void remove()}>
            {deleting ? "Excluindo…" : "Excluir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
