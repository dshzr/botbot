"use client";

import { FiKey as KeyRound, FiPlus as Plus, FiTrash2 as Trash2, FiX as X } from "react-icons/fi";
import { FormField, Group, TagsInput } from "@/components/attendant-editor/shared";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  type ConnectorView,
  emptyHttpTool,
  FIELD_TYPES,
  type FieldErrors,
  type FieldType,
  fieldsToSchema,
  type HeaderRow,
  HTTP_METHODS,
  type HttpConnectorForm,
  type HttpMethod,
  type HttpToolForm,
  hostFromUrl,
  type SchemaField,
  schemaToFields,
} from "@/lib/connectors";
import { TestPanel } from "./test-panel";

type Update = (change: (form: HttpConnectorForm) => void, path?: string) => void;

/**
 * Conector HTTP: nome, descrição, domínios permitidos e uma ou mais ferramentas (método, URL com
 * `{{variáveis}}`, cabeçalhos com opção "secreto", corpo modelo, parâmetros e tempo limite), cada
 * uma com o painel Testar quando já salva.
 */
export function HttpForm({
  form,
  update,
  errors,
  saved,
  dirty,
  onTested,
}: {
  form: HttpConnectorForm;
  update: Update;
  errors: FieldErrors;
  saved: ConnectorView | null;
  dirty: boolean;
  onTested?: () => void;
}) {
  return (
    <div className="space-y-8">
      <Group label="Conector">
        <FormField path="name" label="Nome" error={errors.name}>
          <Input
            id="campo-name"
            value={form.name}
            maxLength={100}
            placeholder="Ex.: API da loja"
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
        <FormField
          path="allowedHosts"
          label="Domínios permitidos"
          description="As ferramentas só chamam estes domínios. O domínio da URL entra aqui sozinho; use *.loja.com para os subdomínios."
          error={errors.allowedHosts}
        >
          <TagsInput
            id="campo-allowedHosts"
            label="Domínios permitidos"
            values={form.allowedHosts}
            placeholder="api.loja.com.br"
            invalid={Boolean(errors.allowedHosts)}
            onChange={(values) =>
              update(
                (f) => (f.allowedHosts = [...new Set(values.map((v) => v.toLowerCase()))]),
                "allowedHosts",
              )
            }
          />
        </FormField>
      </Group>

      {form.tools.map((tool, i) => (
        <ToolCard
          key={tool.id ?? `nova-${i}`}
          index={i}
          tool={tool}
          update={update}
          errors={errors}
          connectorId={saved?.id ?? null}
          dirty={dirty}
          onTested={onTested}
          removable={form.tools.length > 1}
        />
      ))}
      {errors.tools ? (
        <p role="alert" className="text-body text-destructive">
          {errors.tools}
        </p>
      ) : null}
      <Button
        variant="secondary"
        onClick={() => update((f) => f.tools.push(emptyHttpTool()), "tools")}
      >
        <Plus data-icon="inline-start" />
        Adicionar ferramenta
      </Button>
    </div>
  );
}

function ToolCard({
  index,
  tool,
  update,
  errors,
  connectorId,
  dirty,
  onTested,
  removable,
}: {
  index: number;
  tool: HttpToolForm;
  update: Update;
  errors: FieldErrors;
  connectorId: string | null;
  dirty: boolean;
  onTested?: () => void;
  removable: boolean;
}) {
  const p = `tools.${index}`;
  const set = (change: (t: HttpToolForm) => void, field?: string) =>
    update(
      (f) => {
        const t = f.tools[index];
        if (t) change(t);
      },
      field ? `${p}.${field}` : undefined,
    );

  function addHostFromUrl() {
    const host = hostFromUrl(tool.urlTemplate);
    if (!host) return;
    update((f) => {
      if (!f.allowedHosts.includes(host)) f.allowedHosts.push(host);
    }, `${p}.urlTemplate`);
  }

  function setSchemaMode(mode: "campos" | "json") {
    set((t) => {
      if (mode === t.schemaMode) return;
      if (mode === "json") {
        t.schemaText = JSON.stringify(fieldsToSchema(t.fields), null, 2);
      } else {
        try {
          const fields = schemaToFields(JSON.parse(t.schemaText));
          if (!fields) return;
          t.fields = fields;
        } catch {
          return;
        }
      }
      t.schemaMode = mode;
    }, "fields");
  }

  const schema = (() => {
    if (tool.schemaMode === "campos") return fieldsToSchema(tool.fields);
    try {
      return JSON.parse(tool.schemaText) as Record<string, unknown>;
    } catch {
      return {};
    }
  })();

  return (
    <section aria-label={`Ferramenta ${tool.name || index + 1}`} className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="section-label">Ferramenta {tool.name ? `“${tool.name}”` : index + 1}</h3>
        {removable ? (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:bg-destructive-soft"
            onClick={() => update((f) => f.tools.splice(index, 1), "tools")}
          >
            <Trash2 data-icon="inline-start" />
            Remover ferramenta
          </Button>
        ) : null}
      </div>
      <div className="space-y-5 rounded-(--radius-card) bg-card p-5 shadow-(--surface-shadow)">
        <div className="grid gap-5 sm:grid-cols-[1fr_auto]">
          <FormField
            path={`${p}.name`}
            label="Nome da ferramenta"
            description="Letras minúsculas, números ou _, como status_pedido."
            error={errors[`${p}.name`]}
          >
            <Input
              id={`campo-tools-${index}-name`}
              value={tool.name}
              maxLength={48}
              placeholder="status_pedido"
              className="font-mono"
              aria-invalid={errors[`${p}.name`] ? true : undefined}
              onChange={(e) => set((t) => (t.name = e.target.value.toLowerCase()), "name")}
            />
          </FormField>
          <div className="flex items-center gap-3 sm:pt-8">
            <Switch
              id={`campo-tools-${index}-enabled`}
              checked={tool.enabled}
              onCheckedChange={(on) => set((t) => (t.enabled = on))}
            />
            <label htmlFor={`campo-tools-${index}-enabled`} className="text-body">
              Ligada
            </label>
          </div>
        </div>
        <FormField
          path={`${p}.description`}
          label="Descrição para o modelo"
          description="Diga o que a ferramenta faz e quando usar. O modelo decide por este texto."
          error={errors[`${p}.description`]}
        >
          <Textarea
            id={`campo-tools-${index}-description`}
            value={tool.description}
            maxLength={1000}
            placeholder="Consulta o status de um pedido pelo número."
            aria-invalid={errors[`${p}.description`] ? true : undefined}
            onChange={(e) => set((t) => (t.description = e.target.value), "description")}
          />
        </FormField>
        <div className="grid gap-5 sm:grid-cols-[8rem_1fr]">
          <FormField path={`${p}.method`} label="Método">
            <NativeSelect
              id={`campo-tools-${index}-method`}
              value={tool.method}
              onChange={(e) => set((t) => (t.method = e.target.value as HttpMethod), "method")}
            >
              {HTTP_METHODS.map((m) => (
                <NativeSelectOption key={m} value={m}>
                  {m}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </FormField>
          <FormField
            path={`${p}.urlTemplate`}
            label="URL"
            description="Use {{nome}} para os parâmetros, como https://api.loja.com/pedidos/{{pedido}}."
            error={errors[`${p}.urlTemplate`]}
          >
            <Input
              id={`campo-tools-${index}-urlTemplate`}
              value={tool.urlTemplate}
              inputMode="url"
              spellCheck={false}
              placeholder="https://api.loja.com/pedidos/{{pedido}}"
              className="font-mono"
              aria-invalid={errors[`${p}.urlTemplate`] ? true : undefined}
              onChange={(e) => set((t) => (t.urlTemplate = e.target.value), "urlTemplate")}
              onBlur={addHostFromUrl}
            />
          </FormField>
        </div>

        <Headers index={index} tool={tool} set={set} error={errors[`${p}.headers`]} />

        {tool.method !== "GET" ? (
          <FormField
            path={`${p}.bodyText`}
            label="Corpo (JSON, opcional)"
            description='Um valor inteiro "{{nome}}" vira o valor do parâmetro (número, texto…).'
            error={errors[`${p}.bodyText`]}
          >
            <Textarea
              id={`campo-tools-${index}-bodyText`}
              value={tool.bodyText}
              rows={4}
              spellCheck={false}
              placeholder={'{"pedido": "{{pedido}}"}'}
              className="font-mono text-footnote"
              aria-invalid={errors[`${p}.bodyText`] ? true : undefined}
              onChange={(e) => set((t) => (t.bodyText = e.target.value), "bodyText")}
            />
          </FormField>
        ) : null}

        <Params index={index} tool={tool} set={set} setMode={setSchemaMode} errors={errors} />

        <FormField
          path={`${p}.timeoutSeconds`}
          label="Tempo limite (segundos)"
          description="De 1 a 30. Passou disso, a chamada é cancelada."
          error={errors[`${p}.timeoutSeconds`]}
        >
          <Input
            id={`campo-tools-${index}-timeoutSeconds`}
            inputMode="numeric"
            value={tool.timeoutSeconds}
            className="max-w-32"
            aria-invalid={errors[`${p}.timeoutSeconds`] ? true : undefined}
            onChange={(e) => set((t) => (t.timeoutSeconds = e.target.value), "timeoutSeconds")}
          />
        </FormField>

        {connectorId ? (
          <TestPanel
            key={tool.id ?? "nova"}
            connectorId={connectorId}
            toolId={tool.id}
            toolName={tool.name}
            inputSchema={schema}
            dirty={dirty}
            onTested={onTested}
          />
        ) : (
          <p className="rounded-(--radius-row) bg-secondary px-4 py-3 text-footnote text-muted-foreground">
            Salve o conector para testar esta ferramenta.
          </p>
        )}
      </div>
    </section>
  );
}

type SetTool = (change: (t: HttpToolForm) => void, field?: string) => void;

function patchHeader(set: SetTool, j: number, patch: Partial<HeaderRow>) {
  set((t) => {
    const row = t.headers[j];
    if (row) Object.assign(row, patch);
  }, "headers");
}

function patchField(set: SetTool, j: number, patch: Partial<SchemaField>) {
  set((t) => {
    const row = t.fields[j];
    if (row) Object.assign(row, patch);
  }, "fields");
}

function Headers({
  index,
  tool,
  set,
  error,
}: {
  index: number;
  tool: HttpToolForm;
  set: SetTool;
  error?: string;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 text-body font-medium">Cabeçalhos</legend>
      {tool.headers.length === 0 ? (
        <p className="text-footnote text-muted-foreground">Nenhum cabeçalho.</p>
      ) : (
        <ul className="space-y-2">
          {tool.headers.map((h, j) => {
            const id = `cab-${index}-${j}`;
            const keep = h.secret && h.secretRef && h.value === "" && h.preview !== null;
            return (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: linhas sem id próprio.
                key={j}
                className="flex flex-wrap items-center gap-2 rounded-(--radius-row) bg-muted/50 p-2"
              >
                <Input
                  aria-label={`Nome do cabeçalho ${j + 1}`}
                  value={h.name}
                  placeholder="Authorization"
                  className="w-40 font-mono"
                  onChange={(e) => patchHeader(set, j, { name: e.target.value })}
                />
                {keep ? (
                  <span className="flex min-w-40 flex-1 items-center gap-2 text-body">
                    <KeyRound className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="font-mono">
                      <span className="sr-only">Valor salvo: </span>
                      {h.preview}
                    </span>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() =>
                        set((t) => {
                          const row = t.headers[j];
                          if (row) row.preview = null;
                        }, "headers")
                      }
                    >
                      Trocar
                    </Button>
                  </span>
                ) : (
                  <Input
                    aria-label={`Valor do cabeçalho ${j + 1}`}
                    type={h.secret ? "password" : "text"}
                    autoComplete="off"
                    value={h.value}
                    placeholder={h.secret ? "Valor secreto" : "valor"}
                    className="min-w-40 flex-1 font-mono"
                    onChange={(e) => patchHeader(set, j, { value: e.target.value })}
                  />
                )}
                <label htmlFor={id} className="flex items-center gap-1.5 text-footnote">
                  <Checkbox
                    id={id}
                    aria-label={`Secreto${tool.headers.length > 1 ? ` (${h.name || j + 1})` : ""}`}
                    checked={h.secret}
                    disabled={Boolean(h.secretRef)}
                    onCheckedChange={(on) =>
                      set((t) => {
                        const row = t.headers[j];
                        if (row) row.secret = on;
                      }, "headers")
                    }
                  />
                  Secreto
                </label>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remover cabeçalho ${h.name || j + 1}`}
                  onClick={() => set((t) => t.headers.splice(j, 1), "headers")}
                >
                  <X />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-footnote text-destructive">
          {error}
        </p>
      ) : (
        <p className="text-footnote text-muted-foreground">
          O valor de um cabeçalho secreto é guardado cifrado e depois só aparece a prévia.
        </p>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() =>
          set(
            (t) =>
              t.headers.push({
                name: "",
                value: "",
                secret: false,
                secretRef: null,
                preview: null,
              }),
            "headers",
          )
        }
      >
        <Plus data-icon="inline-start" />
        Adicionar cabeçalho
      </Button>
    </fieldset>
  );
}

function Params({
  index,
  tool,
  set,
  setMode,
  errors,
}: {
  index: number;
  tool: HttpToolForm;
  set: SetTool;
  setMode: (mode: "campos" | "json") => void;
  errors: FieldErrors;
}) {
  const p = `tools.${index}`;
  const error = errors[`${p}.fields`] ?? errors[`${p}.inputSchema`];
  return (
    <fieldset className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <legend id={`params-${index}`} className="text-body font-medium">
          Parâmetros
        </legend>
        <Segmented
          size="sm"
          aria-labelledby={`params-${index}`}
          value={tool.schemaMode}
          onValueChange={setMode}
          options={[
            { value: "campos", label: "Campos" },
            { value: "json", label: "JSON Schema" },
          ]}
        />
      </div>
      {tool.schemaMode === "json" ? (
        <Textarea
          id={`campo-tools-${index}-inputSchema`}
          aria-label="JSON Schema dos parâmetros"
          value={tool.schemaText}
          rows={8}
          spellCheck={false}
          className="font-mono text-footnote"
          aria-invalid={errors[`${p}.inputSchema`] ? true : undefined}
          onChange={(e) => set((t) => (t.schemaText = e.target.value), "inputSchema")}
        />
      ) : (
        <>
          {tool.fields.length === 0 ? (
            <p className="text-footnote text-muted-foreground">
              Sem parâmetros: o modelo chama a ferramenta sem informar nada.
            </p>
          ) : (
            <ul className="space-y-2">
              {tool.fields.map((f, j) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: linhas sem id próprio.
                  key={j}
                  className="flex flex-wrap items-center gap-2 rounded-(--radius-row) bg-muted/50 p-2"
                >
                  <Input
                    aria-label={`Nome do parâmetro ${j + 1}`}
                    value={f.name}
                    placeholder="pedido"
                    className="w-36 font-mono"
                    onChange={(e) => patchField(set, j, { name: e.target.value.trim() })}
                  />
                  <NativeSelect
                    aria-label={`Tipo do parâmetro ${j + 1}`}
                    value={f.type}
                    onChange={(e) => patchField(set, j, { type: e.target.value as FieldType })}
                  >
                    {FIELD_TYPES.map((ft) => (
                      <NativeSelectOption key={ft.value} value={ft.value}>
                        {ft.label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  <Input
                    aria-label={`Descrição do parâmetro ${j + 1}`}
                    value={f.description}
                    placeholder="O que é (para o modelo)"
                    className="min-w-40 flex-1"
                    onChange={(e) => patchField(set, j, { description: e.target.value })}
                  />
                  <label
                    htmlFor={`obrig-${index}-${j}`}
                    className="flex items-center gap-1.5 text-footnote"
                  >
                    <Checkbox
                      id={`obrig-${index}-${j}`}
                      aria-label={`Obrigatório (${f.name || j + 1})`}
                      checked={f.required}
                      onCheckedChange={(on) =>
                        set((t) => {
                          const row = t.fields[j];
                          if (row) row.required = on;
                        }, "fields")
                      }
                    />
                    Obrigatório
                  </label>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`Remover parâmetro ${f.name || j + 1}`}
                    onClick={() => set((t) => t.fields.splice(j, 1), "fields")}
                  >
                    <X />
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              set(
                (t) => t.fields.push({ name: "", type: "string", description: "", required: true }),
                "fields",
              )
            }
          >
            <Plus data-icon="inline-start" />
            Adicionar parâmetro
          </Button>
        </>
      )}
      {error ? (
        <p role="alert" className="text-footnote text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
