"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { apiFetch, errorMessage, invalidFields } from "@/lib/api";

type Workspace = { id: string; name: string; timezone: string };

export function ContaForms({
  workspace,
  timezones,
}: {
  workspace: Workspace;
  timezones: string[];
}) {
  return (
    <div className="space-y-8">
      <section>
        <h2 className="section-label mb-2">Workspace</h2>
        <WorkspaceForm workspace={workspace} timezones={timezones} />
      </section>
      <section>
        <h2 className="section-label mb-2">Senha</h2>
        <PasswordForm />
      </section>
    </div>
  );
}

function WorkspaceForm({ workspace, timezones }: { workspace: Workspace; timezones: string[] }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function salvar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setErro(null);
    setEnviando(true);
    try {
      await apiFetch("/api/workspace", {
        method: "PATCH",
        body: { name: String(form.get("name")), timezone: String(form.get("timezone")) },
      });
      toast.success("Conta atualizada");
      router.refresh();
    } catch (err) {
      const fields = invalidFields(err);
      setErro(
        fields.includes("timezone")
          ? "Fuso horário inválido."
          : fields.includes("name")
            ? "Informe o nome do workspace."
            : errorMessage(err),
      );
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={salvar}>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="ws-name">Nome do workspace</FieldLabel>
              <Input
                id="ws-name"
                name="name"
                defaultValue={workspace.name}
                required
                maxLength={200}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="ws-timezone">Fuso horário</FieldLabel>
              <NativeSelect id="ws-timezone" name="timezone" defaultValue={workspace.timezone}>
                {timezones.map((tz) => (
                  <NativeSelectOption key={tz} value={tz}>
                    {tz.replaceAll("_", " ")}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <FieldDescription>Usado nos horários de atendimento e nas datas.</FieldDescription>
            </Field>
            {erro ? <FieldError role="alert">{erro}</FieldError> : null}
            <div className="flex justify-end">
              <Button type="submit" disabled={enviando}>
                {enviando ? "Salvando…" : "Salvar alterações"}
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}

function PasswordForm() {
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function trocar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const newPassword = String(form.get("newPassword"));
    if (newPassword !== String(form.get("confirmPassword"))) {
      setErro("A confirmação não confere com a nova senha.");
      return;
    }
    setErro(null);
    setEnviando(true);
    try {
      await apiFetch("/api/auth/change-password", {
        method: "POST",
        body: {
          currentPassword: String(form.get("currentPassword")),
          newPassword,
          // As outras sessões (outros navegadores) saem.
          revokeOtherSessions: true,
        },
      });
      formEl.reset();
      toast.success("Senha alterada");
    } catch (err) {
      setErro(errorMessage(err, "Não foi possível trocar a senha."));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <Card>
      <CardContent>
        <form onSubmit={trocar}>
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel htmlFor="pw-current">Senha atual</FieldLabel>
              <Input
                id="pw-current"
                name="currentPassword"
                type="password"
                autoComplete="current-password"
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="pw-new">Nova senha</FieldLabel>
              <Input
                id="pw-new"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={8}
                maxLength={128}
                required
              />
              <FieldDescription>Ao menos 8 caracteres.</FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="pw-confirm">Confirmar nova senha</FieldLabel>
              <Input
                id="pw-confirm"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                required
              />
            </Field>
            {erro ? <FieldError role="alert">{erro}</FieldError> : null}
            <div className="flex justify-end">
              <Button type="submit" variant="secondary" disabled={enviando}>
                {enviando ? "Trocando…" : "Trocar senha"}
              </Button>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
