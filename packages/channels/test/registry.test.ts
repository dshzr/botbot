import { describe, expect, it } from "vitest";
import { ChannelNotRegisteredError, createChannelRegistry, webChannel } from "../src/index.ts";

describe("registro de canais", () => {
  it("acha o canal pelo tipo, troca ao registrar de novo e recusa tipo ausente", async () => {
    const reg = createChannelRegistry([webChannel("widget")]);
    expect(reg.get("widget").kind).toBe("widget");
    expect(() => reg.get("whatsapp_qr")).toThrow(ChannelNotRegisteredError);
    const custom = { kind: "widget" as const, deliver: async () => ({ externalId: "x" }) };
    reg.register(custom);
    expect(reg.get("widget")).toBe(custom);
  });

  it("canal web não chama nada e não tem id externo", async () => {
    const out = await webChannel("pagina_publica").deliver({} as never);
    expect(out).toEqual({ externalId: null });
  });
});
