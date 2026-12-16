"use client";

import { useState } from "react";
import { FiKey as KeyRound, FiRotateCcw as ListRestart, FiLink as Plug } from "react-icons/fi";
import { FormField, Group } from "@/components/attendant-editor/shared";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import {
  type ConnectorView,
  connectorFailure,
  discoverMcpTools,
  type FieldErrors,
  isSupportedToolName,
  type McpConnectorForm,
  type McpTransport,
  TRANSPORT_LABEL,
} from "@/lib/connectors";
import { TestPanel } from "./test-panel";
import { ToolPicker } from "./tool-picker";

type Update = (change: (form: McpConnectorForm) => void, path?: string) => void;

/**
 * Conector MCP: endereço do servidor, transporte, cabeçalho de autenticação (guardado cifrado;
 * depois só a prévia) e "Listar ferramentas" para escolher quais ficam disponíveis.
 */
export function McpForm({
  form,
  update,
  errors,
  saved,
  savedToolIds,
  dirty,
  onTested,
}: {
  form: McpConnectorForm;
  update: Update;
  errors: FieldErrors;
  saved: ConnectorView | null;
  /** Ferramentas já salvas (nome → id), para o painel Testar. */
  savedToolIds: Record<string, string>;
  dirty: boolean;
  onTested?: () => void;
}) {
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);

  // Na edição, sem trocar o cabeçalho, a descoberta não tem como mandar o valor salvo.
  const authForDiscover =
    form.authAction === "trocar" && form.authHeader.trim() ? form.authHeader.trim() : null;
  const missingSavedAuth = form.authAction === "manter" && form.authPreview !== null;

  async function discover() {
    if (!/^https?:\/\/\S+$/i.test(form.url.trim())) {
      setDiscoverError("Informe o endereço do servidor antes de listar.");
      return;
    }
    setDiscovering(true);
    setDiscoverError(null);
    try {
      const tools = await discoverMcpTools({
        url: form.url.trim(),
        transport: form.transport,
        authHeader: authForDiscover,
      });
      update((f) => {
        const known = new Map(f.available.map((t) => [t.name, t]));
        for (const t of tools) known.set(t.name, t);
        f.available = [...known.values()];
        // Na primeira listagem, já marca todas; depois, mantém a escolha.
        if (f.selected.length === 0) {
          f.selected = tools.map((t) => t.name).filter(isSupportedToolName);
        }
      }, "tools");
      if (tools.length === 0) setDiscoverError("O servidor não ofereceu nenhuma ferramenta.");
    } catch (err) {
      setDiscoverError(connectorFailure(err).message);
    } finally {
      setDiscovering(false);
    }
  }

  return (
    <div className="space-y-8">
      <Group label="Conector">
        <FormField path="name" label="Nome" error={errors.name}>
          <Input
            id="campo-name"
            value={form.name}
            maxLength={100}
            placeholder="Ex.: Agenda da clínica"
            aria-invalid={errors.name ? true : undefined}
            onChange={(e) => update((f) => (f.name = e.target.value), "name")}
          />
        </FormField>
        <FormField path="description" label="Descrição (opcional)" error={errors.description}>
          <Input
            id="campo-description"
            value={form.description}
            maxLength={500}
            onChange={(e) => update((f) => (f.description = e.target.value), "description")}
          />
        </FormField>
      </Group>

      <Group label="Servidor MCP">
        <FormField
          path="url"
          label="Endereço"
          description="Endereço público do servidor MCP. Redes internas ou locais são bloqueadas."
          error={errors.url}
        >
          <Input
            id="campo-url"
            value={form.url}
            inputMode="url"
            spellCheck={false}
            placeholder="https://mcp.exemplo.com/mcp"
            className="font-mono"
            aria-invalid={errors.url ? true : undefined}
            onChange={(e) => update((f) => (f.url = e.target.value), "url")}
          />
        </FormField>
        <FormField path="transport" label="Transporte">
          <Segmented
            aria-label="Transporte"
            value={form.transport}
            onValueChange={(v: McpTransport) => update((f) => (f.transport = v), "transport")}
            options={(Object.keys(TRANSPORT_LABEL) as McpTransport[]).map((v) => ({
              value: v,
              label: TRANSPORT_LABEL[v],
            }))}
          />
        </FormField>
        <FormField
          path="authHeader"
          label="Cabeçalho de autenticação (opcional)"
          description="Vai como Authorization, por exemplo Bearer seu-token. Fica guardado cifrado."
          error={errors.authHeader}
        >
          {form.authAction === "manter" && form.authPreview !== null ? (
            <div className="flex flex-wrap items-center gap-2 text-body">
              <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
              <span className="font-mono">
                <span className="sr-only">Valor salvo: </span>
                {form.authPreview}
              </span>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => update((f) => (f.authAction = "trocar"), "authHeader")}
              >
                Trocar
              </Button>
              <Button
                variant="ghost"
                size="xs"
                className="text-destructive"
                onClick={() => update((f) => (f.authAction = "apagar"), "authHeader")}
              >
                Remover
              </Button>
            </div>
          ) : form.authAction === "apagar" ? (
            <div className="flex flex-wrap items-center gap-2 text-body text-muted-foreground">
              O cabeçalho será removido ao salvar.
              <Button
                variant="ghost"
                size="xs"
                onClick={() => update((f) => (f.authAction = "manter"), "authHeader")}
              >
                Desfazer
              </Button>
            </div>
          ) : (
            <Input
              id="campo-authHeader"
              type="password"
              autoComplete="off"
              value={form.authHeader}
              placeholder="Bearer …"
              className="font-mono"
              onChange={(e) => update((f) => (f.authHeader = e.target.value), "authHeader")}
            />
          )}
        </FormField>
      </Group>

      <section aria-label="Ferramentas do servidor" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="section-label">Ferramentas</h3>
          <Button variant="secondary" size="sm" onClick={discover} disabled={discovering}>
            <ListRestart data-icon="inline-start" />
            {discovering ? "Listando…" : "Listar ferramentas"}
          </Button>
        </div>
        {missingSavedAuth ? (
          <p className="text-footnote text-muted-foreground">
            Para listar com autenticação, use Trocar e informe o cabeçalho de novo.
          </p>
        ) : null}
        {discoverError ? (
          <p role="alert" className="text-body text-destructive">
            {discoverError}
          </p>
        ) : null}
        {form.available.length === 0 ? (
          <EmptyState icon={Plug} title="Nenhuma ferramenta listada">
            Informe o endereço e toque em Listar ferramentas para ver o que o servidor oferece.
          </EmptyState>
        ) : (
          <ToolPicker
            idPrefix="mcp"
            groups={[
              {
                label: form.name.trim() || "Servidor MCP",
                items: form.available.map((t) => ({
                  key: t.name,
                  title: t.name,
                  description: t.description,
                  ...(isSupportedToolName(t.name)
                    ? {}
                    : { disabled: true, badge: "nome não suportado" }),
                })),
              },
            ]}
            selected={form.selected}
            onToggle={(name, on) =>
              update((f) => {
                f.selected = on
                  ? [...new Set([...f.selected, name])]
                  : f.selected.filter((n) => n !== name);
              }, "tools")
            }
          />
        )}
        {errors.tools ? (
          <p role="alert" className="text-body text-destructive">
            {errors.tools}
          </p>
        ) : null}
      </section>

      {saved && form.available.some((t) => savedToolIds[t.name]) ? (
        <section aria-label="Testar ferramentas" className="space-y-3">
          <h3 className="section-label">Testar</h3>
          {form.available
            .filter((t) => savedToolIds[t.name])
            .map((t) => (
              <div key={t.name} className="space-y-1">
                <p className="text-body font-medium">{t.name}</p>
                <TestPanel
                  connectorId={saved.id}
                  toolId={savedToolIds[t.name]}
                  toolName={t.name}
                  inputSchema={t.inputSchema}
                  dirty={dirty}
                  onTested={onTested}
                />
              </div>
            ))}
        </section>
      ) : null}
    </div>
  );
}
