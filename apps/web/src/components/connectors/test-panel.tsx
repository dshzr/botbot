"use client";

import { useState } from "react";
import { FiDroplet as FlaskConical } from "react-icons/fi";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import {
  connectorFailure,
  exampleArgs,
  runToolTest,
  type TestResult,
  testErrorLabel,
} from "@/lib/connectors";

/**
 * Painel Testar: roda a ferramenta salva com argumentos de exemplo e mostra status HTTP, tempo
 * e o corpo devolvido (já cortado pelo servidor). Ferramenta ainda não salva não pode testar.
 */
export function TestPanel({
  connectorId,
  toolId,
  toolName,
  inputSchema,
  dirty,
  onTested,
}: {
  connectorId: string;
  toolId: string | undefined;
  toolName: string;
  inputSchema: Record<string, unknown>;
  /** Há alterações não salvas: o teste usa a versão salva. */
  dirty: boolean;
  /** Chamado depois de cada teste (o servidor atualiza o status do conector). */
  onTested?: () => void;
}) {
  const [argsText, setArgsText] = useState(() => JSON.stringify(exampleArgs(inputSchema), null, 2));
  const [argsError, setArgsError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const id = `testar-${toolId ?? toolName}`;

  async function run() {
    let args: unknown;
    try {
      args = JSON.parse(argsText);
    } catch {
      args = null;
    }
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      setArgsError('Use um objeto JSON, como {"pedido": "123"}.');
      return;
    }
    if (!toolId) return;
    setArgsError(null);
    setFailure(null);
    setResult(null);
    setRunning(true);
    try {
      setResult(await runToolTest(connectorId, toolId, args as Record<string, unknown>));
      onTested?.();
    } catch (err) {
      setFailure(connectorFailure(err).message);
    } finally {
      setRunning(false);
    }
  }

  if (!toolId) {
    return (
      <p className="rounded-(--radius-row) bg-secondary px-4 py-3 text-footnote text-muted-foreground">
        Salve o conector para testar esta ferramenta.
      </p>
    );
  }

  return (
    <section
      aria-label={`Testar ${toolName}`}
      className="space-y-3 rounded-(--radius-row) bg-muted/50 p-4"
    >
      <Field data-invalid={argsError ? true : undefined}>
        <FieldLabel htmlFor={id}>Argumentos do teste</FieldLabel>
        <Textarea
          id={id}
          value={argsText}
          rows={4}
          spellCheck={false}
          className="font-mono text-footnote"
          aria-invalid={argsError ? true : undefined}
          onChange={(e) => {
            setArgsText(e.target.value);
            setArgsError(null);
          }}
        />
        {argsError ? (
          <FieldError>{argsError}</FieldError>
        ) : (
          <FieldDescription>
            {dirty
              ? "O teste usa a versão salva. Salve antes para testar as alterações."
              : "Valores de exemplo, como o modelo mandaria."}
          </FieldDescription>
        )}
      </Field>
      <Button variant="secondary" size="sm" disabled={running} onClick={() => void run()}>
        <FlaskConical data-icon="inline-start" />
        {running ? "Testando…" : "Testar"}
      </Button>

      {failure ? (
        <p role="alert" className="text-body text-destructive">
          {failure}
        </p>
      ) : null}
      {result ? (
        <div role="status" aria-label="Resultado do teste" className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-footnote">
            <Badge variant={result.ok ? "ok" : "destructive"}>
              {result.ok ? "Funcionou" : "Falhou"}
            </Badge>
            {result.status !== null ? (
              <span className="tabular-nums">Status {result.status}</span>
            ) : null}
            <span className="text-muted-foreground tabular-nums">{result.durationMs} ms</span>
          </div>
          {result.error ? (
            <p className="text-body text-destructive-strong">{testErrorLabel(result.error)}</p>
          ) : null}
          {result.body ? (
            <pre className="max-h-64 overflow-auto rounded-xl bg-input p-3 font-mono text-footnote break-all whitespace-pre-wrap">
              {result.body}
            </pre>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
