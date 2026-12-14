"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { apiFetch, errorMessage } from "@/lib/api";

export function LoginForm() {
  const router = useRouter();
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  async function entrar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setErro(null);
    setEnviando(true);
    try {
      await apiFetch("/api/auth/sign-in/email", {
        method: "POST",
        body: { email: String(form.get("email")), password: String(form.get("password")) },
        redirectOn401: false,
      });
      router.replace("/atendentes");
      router.refresh();
    } catch (err) {
      setErro(errorMessage(err, "Não foi possível entrar."));
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={entrar}>
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="email">E-mail</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="email" required autoFocus />
        </Field>
        <Field>
          <FieldLabel htmlFor="password">Senha</FieldLabel>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
          />
        </Field>
        {erro ? <FieldError role="alert">{erro}</FieldError> : null}
        <Button type="submit" size="lg" className="w-full" disabled={enviando}>
          {enviando ? "Entrando…" : "Entrar"}
        </Button>
      </FieldGroup>
    </form>
  );
}
