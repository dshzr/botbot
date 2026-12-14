"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ApiError, apiFetch, errorMessage, invalidFields } from "@/lib/api";
import {
  buildProviderPatch,
  kindLabel,
  PROVIDER_KINDS,
  type Provider,
  type ProviderKind,
} from "@/lib/providers";

const FIELD_NAMES: Record<string, string> = {
  name: "nome",
  baseUrl: "URL base",
  secret: "chave de API",
};

/**
 * Cadastro e edição de provedor. A chave fica só no campo (não controlado, sem estado do
 * React) até o envio; depois de salvar o formulário é limpo e o diálogo fecha. Na edição
 * (`provider`), o campo da chave começa vazio — vazio mantém a atual, digitar substitui — e
 * a chave guardada nunca volta para o navegador (só `••••1234` no placeholder).
 */
export function ProviderForm({
  provider,
  onSaved,
}: {
  provider?: Provider;
  onSaved: (p: Provider) => void;
}) {
  const editing = provider !== undefined;
  const [kind, setKind] = useState<ProviderKind>(provider?.kind ?? "openrouter");
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const needsBaseUrl = PROVIDER_KINDS.find((k) => k.kind === kind)?.needsBaseUrl ?? false;

  async function salvar(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    setErro(null);
    const secret = String(form.get("secret") ?? "").trim();
    const baseUrl = String(form.get("baseUrl") ?? "").trim();
    const name = String(form.get("name") ?? "").trim();
    let request: { path: string; method: "POST" | "PATCH"; body: object };
    if (provider) {
      const patch = buildProviderPatch(provider, { name, baseUrl, secret });
      if (!patch.ok) {
        setErro(errorMessage(new ApiError(400, patch.error)));
        return;
      }
      request = { path: `/api/providers/${provider.id}`, method: "PATCH", body: patch.body };
    } else {
      request = {
        path: "/api/providers",
        method: "POST",
        body: {
          kind,
          name,
          ...(secret ? { secret } : {}),
          ...(needsBaseUrl && baseUrl ? { baseUrl } : {}),
        },
      };
    }
    setEnviando(true);
    try {
      const saved = await apiFetch<Provider>(request.path, {
        method: request.method,
        body: request.body,
      });
      formEl.reset();
      onSaved(saved);
    } catch (err) {
      const fields = invalidFields(err).map((f) => FIELD_NAMES[f] ?? f);
      setErro(fields.length > 0 ? `Confira: ${fields.join(", ")}.` : errorMessage(err));
    } finally {
      setEnviando(false);
    }
  }

  return (
    <form onSubmit={salvar} autoComplete="off">
      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="provider-kind">Tipo</FieldLabel>
          {editing ? (
            <Input id="provider-kind" value={kindLabel(kind)} readOnly disabled />
          ) : (
            <NativeSelect
              id="provider-kind"
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as ProviderKind)}
            >
              {PROVIDER_KINDS.map((k) => (
                <NativeSelectOption key={k.kind} value={k.kind}>
                  {k.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          )}
        </Field>
        <Field>
          <FieldLabel htmlFor="provider-name">Nome</FieldLabel>
          <Input
            id="provider-name"
            name="name"
            required
            maxLength={100}
            defaultValue={provider?.name}
            placeholder={PROVIDER_KINDS.find((k) => k.kind === kind)?.label}
          />
        </Field>
        {needsBaseUrl ? (
          <Field>
            <FieldLabel htmlFor="provider-base-url">URL base</FieldLabel>
            <Input
              id="provider-base-url"
              name="baseUrl"
              type="url"
              required
              defaultValue={provider?.baseUrl ?? undefined}
              placeholder="https://api.exemplo.com/v1"
            />
            <FieldDescription>
              Endpoint no formato da API da OpenAI (Ollama, Groq…).
            </FieldDescription>
          </Field>
        ) : null}
        <Field>
          <FieldLabel htmlFor="provider-secret">Chave de API</FieldLabel>
          <Input
            id="provider-secret"
            name="secret"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            required={!needsBaseUrl && !editing}
            maxLength={1000}
            placeholder={editing ? (provider.secretPreview ?? "sem chave") : undefined}
          />
          {editing ? (
            <FieldDescription>
              Deixe vazio para manter a chave atual; digite uma nova para substituir.
            </FieldDescription>
          ) : needsBaseUrl ? (
            <FieldDescription>Opcional para servidores locais sem chave.</FieldDescription>
          ) : null}
        </Field>
        {erro ? <FieldError role="alert">{erro}</FieldError> : null}
      </FieldGroup>
      <DialogFooter className="mt-6">
        <DialogClose render={<Button type="button" variant="secondary" />}>Cancelar</DialogClose>
        <Button type="submit" disabled={enviando}>
          {enviando ? "Salvando…" : "Salvar"}
        </Button>
      </DialogFooter>
    </form>
  );
}
