import { describe, expect, it } from "vitest";
import {
  assertSafeBaseUrl,
  createGuardedFetch,
  type LookupAll,
  UnsafeBaseUrlError,
} from "../src/index.ts";

describe("modo estrito (allowPrivate: false)", () => {
  const strict = createGuardedFetch({ allowPrivate: false });

  it("recusa rede privada, loopback e localhost", async () => {
    for (const url of [
      "http://192.168.0.10/",
      "http://10.0.0.5/",
      "http://172.20.1.1/",
      "http://127.0.0.1/",
      "http://[::1]/",
      "http://[fd12::1]/",
      "http://[::ffff:192.168.0.1]/",
      "http://localhost/",
      "http://app.localhost/",
      "http://169.254.169.254/",
    ]) {
      await expect(strict(url), url).rejects.toBeInstanceOf(UnsafeBaseUrlError);
    }
  });

  it("recusa nome que resolve para endereço interno (pré-checagem e conexão)", async () => {
    const lookup: LookupAll = async () => [{ address: "10.1.2.3" }];
    await expect(
      assertSafeBaseUrl("http://intranet.exemplo.com/", { lookup, allowPrivate: false }),
    ).rejects.toBeInstanceOf(UnsafeBaseUrlError);
    const f = createGuardedFetch({ lookup, allowPrivate: false });
    await expect(f("http://intranet.exemplo.com/")).rejects.toBeInstanceOf(UnsafeBaseUrlError);
  });

  it("não recusa 172.32 (fora de 172.16/12)", async () => {
    await expect(
      assertSafeBaseUrl("http://172.32.0.1/", { allowPrivate: false }),
    ).resolves.toBeUndefined();
  });
});

describe("modo padrão", () => {
  it("continua aceitando rede privada e loopback (Ollama)", async () => {
    await expect(assertSafeBaseUrl("http://127.0.0.1:11434")).resolves.toBeUndefined();
    await expect(assertSafeBaseUrl("http://192.168.0.10/")).resolves.toBeUndefined();
    await expect(assertSafeBaseUrl("http://localhost:11434")).resolves.toBeUndefined();
  });
});
