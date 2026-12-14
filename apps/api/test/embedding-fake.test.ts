import { describe, expect, it } from "vitest";
import { useOwner, useTestServer } from "./helpers.ts";

// Sem `embedderFor` injetado: vale o embedder real do servidor, que com
// NODE_ENV=test + EMBEDDINGS_FAKE=1 troca qualquer alvo (inclusive o candidato do PUT) pelo `fake`.
const s = useTestServer({}, { enqueue: async () => {} });
const o = useOwner(s);

describe("PUT /api/workspace/embedding com EMBEDDINGS_FAKE", () => {
  it("testa o candidato com o embedder fake: Ollama local, modelo qualquer", async () => {
    const res = await o.req(s.app(), {
      method: "PUT",
      url: "/api/workspace/embedding",
      payload: { providerId: null, model: "qualquer-modelo" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ target: "ollama-local", model: "qualquer-modelo" });
  });
});
