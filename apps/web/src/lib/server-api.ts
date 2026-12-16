import { cookies } from "next/headers";
import type { CopilotStatus } from "./copilot";
import type { Tema } from "./theme";

// Só no servidor (componentes de servidor): fala direto com a API, repassando o cookie do
// navegador. O navegador usa `apiFetch` (lib/api.ts) pela reescrita `/api/*`.

const API_URL = (process.env.API_URL ?? "http://localhost:3001").replace(/\/+$/, "");

/**
 * Base da API vista pelo navegador para o que não passa pela reescrita `/api/*` do Next (o
 * WebSocket): `PUBLIC_API_URL`; sem ela, a mesma origem em produção e a API direto em dev.
 */
export const BROWSER_API_URL = (
  process.env.PUBLIC_API_URL || (process.env.NODE_ENV === "production" ? "" : API_URL)
).replace(/\/+$/, "");

export type Identity = {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string; timezone: string };
};

export type SetupState = { needsOwner: boolean; needsToken: boolean };

async function serverGet(path: string): Promise<Response> {
  const cookie = (await cookies()).toString();
  return fetch(`${API_URL}${path}`, {
    headers: { accept: "application/json", ...(cookie ? { cookie } : {}) },
    cache: "no-store",
  });
}

export async function getSetupState(): Promise<SetupState> {
  const res = await serverGet("/api/setup");
  if (!res.ok) throw new Error(`GET /api/setup → ${res.status}`);
  return (await res.json()) as SetupState;
}

/** Identidade da sessão atual; `null` sem sessão (401). Outros erros sobem. */
export async function getIdentity(): Promise<Identity | null> {
  const res = await serverGet("/api/me");
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET /api/me → ${res.status}`);
  return (await res.json()) as Identity;
}

export async function getTema(): Promise<Tema> {
  const saved = (await cookies()).get("tema")?.value;
  return saved === "claro" || saved === "escuro" ? saved : "sistema";
}

/** GET autenticado que devolve JSON; sem sessão → `null`. */
export async function serverGetJson<T>(path: string): Promise<T | null> {
  const res = await serverGet(path);
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return (await res.json()) as T;
}

/** GET autenticado que distingue "sem sessão" (401) de "não existe" (404). Outros erros sobem. */
export async function serverGetJsonOrMissing<T>(
  path: string,
): Promise<{ status: "ok"; data: T } | { status: "unauthorized" | "not_found" }> {
  const res = await serverGet(path);
  if (res.status === 401) return { status: "unauthorized" };
  if (res.status === 404) return { status: "not_found" };
  if (!res.ok) throw new Error(`GET ${path} → ${res.status}`);
  return { status: "ok", data: (await res.json()) as T };
}

/**
 * Estado do Copiloto (Plano 8). Só o dono recebe 200; outro papel recebe 403 e a aba some.
 */
export async function getCopilotStatus(): Promise<CopilotStatus | "forbidden" | "unauthorized"> {
  const res = await serverGet("/api/copilot/status");
  if (res.status === 401) return "unauthorized";
  if (res.status === 403) return "forbidden";
  if (!res.ok) throw new Error(`GET /api/copilot/status → ${res.status}`);
  return (await res.json()) as CopilotStatus;
}
