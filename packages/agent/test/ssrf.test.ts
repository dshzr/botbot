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

  it("recusa CGNAT, 198.18/15, multicast e broadcast (só no estrito)", async () => {
    for (const url of [
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://198.18.0.1/",
      "http://198.19.255.1/",
      "http://224.0.0.1/",
      "http://239.255.255.250/",
      "http://255.255.255.255/",
      "http://[ff02::1]/",
    ]) {
      await expect(strict(url), url).rejects.toBeInstanceOf(UnsafeBaseUrlError);
      await expect(assertSafeBaseUrl(url, { allowPrivate: false }), url).rejects.toBeInstanceOf(
        UnsafeBaseUrlError,
      );
    }
    for (const url of ["http://100.63.0.1/", "http://100.128.0.1/", "http://198.20.0.1/"]) {
      await expect(assertSafeBaseUrl(url, { allowPrivate: false }), url).resolves.toBeUndefined();
    }
    await expect(assertSafeBaseUrl("http://100.64.0.1/")).resolves.toBeUndefined();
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
