import { describe, expect, it } from "vitest";
import { scoped } from "../src/index.ts";
import { makeWorkspace, useTestDb } from "../src/testing.ts";

const t = useTestDb();

describe("provedores de assinatura", () => {
  it("só um claude_subscription por workspace, mas um em cada workspace", async () => {
    const db = t.db();
    const a = await makeWorkspace(db, "A");
    const b = await makeWorkspace(db, "B");
    const repo = scoped(db, a.id).providers;
    await repo.insert({ kind: "claude_subscription", name: "Claude" });
    await expect(repo.insert({ kind: "claude_subscription", name: "Outro" })).rejects.toThrow();
    await repo.insert({ kind: "chatgpt_subscription", name: "ChatGPT" });
    await scoped(db, b.id).providers.insert({ kind: "claude_subscription", name: "Claude" });
  });

  it("provedores comuns do mesmo tipo continuam permitidos; risk_acknowledged_at nasce nulo", async () => {
    const db = t.db();
    const a = await makeWorkspace(db, "A");
    const repo = scoped(db, a.id).providers;
    const p1 = await repo.insert({ kind: "openai", name: "1" });
    await repo.insert({ kind: "openai", name: "2" });
    expect(p1.riskAcknowledgedAt).toBeNull();
  });
});
