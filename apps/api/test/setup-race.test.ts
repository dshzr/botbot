import { memberships, user, workspaces } from "@botbot/db";
import { describe, expect, it } from "vitest";
import { owner, useTestServer } from "./helpers.ts";

const s = useTestServer();

describe("setup concorrente", () => {
  it("dois POST /api/setup ao mesmo tempo → exatamente um 201", async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, (_, i) =>
        s.app().inject({
          method: "POST",
          url: "/api/setup",
          payload: { ...owner, email: `dono${i}@example.com` },
        }),
      ),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes).toEqual([201, 403, 403, 403]);
    expect(await s.db().select().from(user)).toHaveLength(1);
    expect(await s.db().select().from(workspaces)).toHaveLength(1);
    expect(await s.db().select().from(memberships)).toHaveLength(1);
  });
});
