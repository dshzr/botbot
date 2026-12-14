import { createHash, timingSafeEqual } from "node:crypto";
import type { Db } from "@botbot/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Auth } from "../auth.ts";
import type { Env } from "../env.ts";
import { createOwner, OwnerExistsError, ownerExists } from "../services/bootstrap.ts";

const SetupBody = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().trim().toLowerCase(),
  password: z.string().min(8).max(128),
  workspaceName: z.string().trim().min(1).max(200),
});

/** Compara em tempo constante (hash SHA-256 dos dois lados, mesmo tamanho). */
function tokenMatches(given: unknown, expected: string): boolean {
  if (typeof given !== "string") return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * Cadastro único do dono. Com `SETUP_TOKEN` definido (obrigatório em produção), o POST exige
 * o header `x-setup-token`. Depois que existe um usuário, só 403.
 */
export async function setupRoutes(app: FastifyInstance, opts: { db: Db; auth: Auth; env: Env }) {
  const { db, auth, env } = opts;
  const config = { public: true };
  const setupToken = env.SETUP_TOKEN;

  app.get("/api/setup", { config }, async () => {
    const needsOwner = !(await ownerExists(db));
    return { needsOwner, needsToken: needsOwner && setupToken !== undefined };
  });

  app.post("/api/setup", { config }, async (request, reply) => {
    if (setupToken !== undefined && !tokenMatches(request.headers["x-setup-token"], setupToken)) {
      return reply.code(403).send({ error: "invalid_setup_token" });
    }
    if (await ownerExists(db)) return reply.code(403).send({ error: "owner_exists" });
    const parsed = SetupBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: "invalid_body",
        fields: parsed.error.issues.map((i) => i.path.join(".")),
      });
    }
    const { password, ...input } = parsed.data;
    // Mesmo hash que o Better Auth usa no login.
    const passwordHash = await (await auth.$context).password.hash(password);
    try {
      const identity = await createOwner(db, { ...input, passwordHash });
      return reply.code(201).send(identity);
    } catch (err) {
      if (err instanceof OwnerExistsError) return reply.code(403).send({ error: "owner_exists" });
      throw err;
    }
  });
}
