import { account, count, type Db, eq, memberships, newId, sql, user, workspaces } from "@botbot/db";

// Único acesso ao banco fora de `scoped()` na API: criar o dono (antes de existir workspace) e
// descobrir o workspace de uma sessão (antes de saber qual workspace usar).

/** Chave do advisory lock que serializa o setup do dono. */
const SETUP_LOCK_KEY = 4_202_612_14;

export type OwnerInput = {
  name: string;
  email: string;
  passwordHash: string;
  workspaceName: string;
};

export type Identity = {
  user: { id: string; name: string; email: string };
  workspace: { id: string; name: string; timezone: string };
};

export class OwnerExistsError extends Error {
  constructor() {
    super("owner_exists");
  }
}

export async function ownerExists(db: Db): Promise<boolean> {
  const [row] = await db.select({ n: count() }).from(user);
  return (row?.n ?? 0) > 0;
}

/**
 * Cria usuário, credencial, workspace e membership `owner` numa transação. O advisory lock
 * garante que dois setups simultâneos não criem dois donos.
 */
export async function createOwner(db: Db, input: OwnerInput): Promise<Identity> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${SETUP_LOCK_KEY})`);
    const [existing] = await tx.select({ id: user.id }).from(user).limit(1);
    if (existing) throw new OwnerExistsError();

    const userId = newId();
    const [u] = await tx
      .insert(user)
      .values({ id: userId, name: input.name, email: input.email, emailVerified: false })
      .returning({ id: user.id, name: user.name, email: user.email });
    await tx.insert(account).values({
      id: newId(),
      userId,
      accountId: userId,
      providerId: "credential",
      password: input.passwordHash,
    });
    const [ws] = await tx
      .insert(workspaces)
      .values({ name: input.workspaceName })
      .returning({ id: workspaces.id, name: workspaces.name, timezone: workspaces.timezone });
    if (!u || !ws) throw new Error("falha ao criar o dono");
    await tx.insert(memberships).values({ workspaceId: ws.id, userId, role: "owner" });
    return { user: u, workspace: ws };
  });
}

export type Role = (typeof memberships.$inferSelect)["role"];

/** Workspace e papel do usuário da sessão (o dono tem exatamente um). */
export async function findMembershipOf(
  db: Db,
  userId: string,
): Promise<{ workspace: Identity["workspace"]; role: Role } | null> {
  const [row] = await db
    .select({
      id: workspaces.id,
      name: workspaces.name,
      timezone: workspaces.timezone,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
    .where(eq(memberships.userId, userId))
    .orderBy(memberships.createdAt)
    .limit(1);
  if (!row) return null;
  const { role, ...workspace } = row;
  return { workspace, role };
}

/** Nome e e-mail do usuário (identidade dos pedidos internos com passe). */
export async function findUserProfile(db: Db, userId: string): Promise<Identity["user"] | null> {
  const [row] = await db
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1);
  return row ?? null;
}
