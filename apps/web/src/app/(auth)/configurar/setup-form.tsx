"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiFetch, errorMessage, invalidFields } from "@/lib/api";

const FIELD_NAMES: Record<string, string> = {
  name: "nome",
  email: "e-mail",
  password: "senha (mínimo 8 caracteres)",
  workspaceName: "nome da empresa",
};

export function SetupForm({ needsToken }: { needsToken: boolean }) {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function criar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setErro(null);
    setEnviando(true);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    try {
      await apiFetch("/api/setup", {
        method: "POST",
        headers: needsToken ? { "x-setup-token": String(form.get("setupToken")) } : undefined,
        body: {
          name: String(form.get("name")),
          email,
          password,
          workspaceName: String(form.get("workspaceName")),
        },
        redirectOn401: false,
      });
      // O setup cria a conta; a sessão vem do login normal.
      await apiFetch("/api/auth/sign-in/email", {
        method: "POST",
        body: { email, password },
        redirectOn401: false,
      });
      router.replace("/atendentes");
      router.refresh();
    } catch (err) {
      const fields = invalidFields(err).map((f) => FIELD_NAMES[f] ?? f);
      setErro(
        fields.length > 0
          ? `Confira: ${fields.join(", ")}.`
          : errorMessage(err, "Não foi possível criar a conta."),
      );
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={criar}>
      <FieldGroup className="gap-4">
        {needsToken ? (
          <Field>
            <FieldLabel htmlFor="setupToken">Token de configuração</FieldLabel>
            <Input id="setupToken" name="setupToken" type="password" autoComplete="off" required />
            <FieldDescription>O valor de SETUP_TOKEN do servidor.</FieldDescription>
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="name">Seu nome</FieldLabel>
          <Input id="name" name="name" autoComplete="name" required maxLength={200} />
        </Field>
        <Field>
          <FieldLabel htmlFor="email">E-mail</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="email" required />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Senha</FieldLabel>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            maxLength={128}
            required
          />
          <FieldDescription>Ao menos 8 caracteres.</FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor="workspaceName">Nome da empresa</FieldLabel>
          <Input id="workspaceName" name="workspaceName" required maxLength={200} />
        </Field>
        {erro ? <FieldError role="alert">{erro}</FieldError> : null}
        <Button type="submit" size="lg" className="w-full" disabled={enviando}>
          {enviando ? "Criando…" : "Criar conta"}
        </Button>
      </FieldGroup>
    </form>
  );
}
