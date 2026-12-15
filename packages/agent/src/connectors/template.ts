/** Variável `{{nome}}` usada no modelo e ausente nos argumentos. */
export class TemplateVariableError extends Error {
  override name = "TemplateVariableError";
  readonly variable: string;
  constructor(variable: string) {
    super(`variável ausente: ${variable}`);
    this.variable = variable;
  }
}

const VAR = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const WHOLE = /^\{\{\s*([A-Za-z0-9_]+)\s*\}\}$/;

function argValue(args: Record<string, unknown>, name: string): unknown {
  if (!Object.hasOwn(args, name) || args[name] === undefined) throw new TemplateVariableError(name);
  return args[name];
}

const asText = (v: unknown): string =>
  typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);

/** Troca cada `{{nome}}` por `encodeURIComponent(String(valor))`. */
export function renderUrlTemplate(template: string, args: Record<string, unknown>): string {
  return template.replace(VAR, (_, name: string) =>
    encodeURIComponent(asText(argValue(args, name))),
  );
}

/**
 * Monta o corpo JSON percorrendo o modelo como dado: string que é inteira `"{{nome}}"` vira o
 * valor JSON do argumento (número, objeto...); `{{nome}}` dentro de texto maior é interpolado
 * como texto. Só valores são interpretados (chaves ficam como estão). Nunca concatena JSON.
 */
export function renderJsonBody(template: unknown, args: Record<string, unknown>): string {
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const whole = WHOLE.exec(node);
      if (whole?.[1]) return argValue(args, whole[1]);
      return node.replace(VAR, (_, name: string) => asText(argValue(args, name)));
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  return JSON.stringify(walk(template));
}

const normalize = (h: string) =>
  h
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

/**
 * Host permitido: igual a uma entrada (sem diferenciar maiúsculas) ou subdomínio de uma
 * entrada `*.dominio` (o próprio `dominio` não entra: cadastre-o à parte).
 */
export function hostAllowed(host: string, allowedHosts: string[]): boolean {
  const h = normalize(host);
  return allowedHosts.some((entry) => {
    const e = normalize(entry.trim());
    if (e.startsWith("*.")) {
      const suffix = e.slice(1); // ".dominio"
      return h.length > suffix.length && h.endsWith(suffix);
    }
    return e !== "" && h === e;
  });
}
