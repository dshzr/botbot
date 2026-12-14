import type { Db } from "@botbot/db";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Auth } from "../auth.ts";
import { createOwner, OwnerExistsError, ownerExists } from "../services/bootstrap.ts";

const SetupBody = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.email().trim().toLowerCase(),
  password: z.string().min(8).max(128),
  workspaceName: z.string().trim().min(1).max(200),
});

/** Cadastro único do dono. Depois que existe um usuário, só 403. */
export async function setupRoutes(app: FastifyInstance, opts: { db: Db; auth: Auth }) {
  const { db, auth } = opts;
  const config = { public: true };

  app.get("/api/setup", { config }, async () => ({ needsOwner: !(await ownerExists(db)) }));

  app.post("/api/setup", { config }, async (request, reply) => {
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
