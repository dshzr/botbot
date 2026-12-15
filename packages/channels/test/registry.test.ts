import { describe, expect, it } from "vitest";
import { ChannelNotRegisteredError, createChannelRegistry, webChatChannel } from "../src/index.ts";

describe("registro de canais", () => {
  it("acha o canal pelo tipo, troca ao registrar de novo e recusa tipo ausente", async () => {
    const reg = createChannelRegistry([webChatChannel("widget")]);
    expect(reg.get("widget").kind).toBe("widget");
    expect(() => reg.get("whatsapp_qr")).toThrow(ChannelNotRegisteredError);
    const custom = { kind: "widget" as const, deliver: async () => ({ externalId: "x" }) };
    reg.register(custom);
    expect(reg.get("widget")).toBe(custom);
  });

  it("canal web (widget e página pública) não chama nada e não tem id externo", async () => {
    for (const kind of ["widget", "pagina_publica"] as const) {
      const channel = webChatChannel(kind);
      expect(channel.kind).toBe(kind);
      expect(await channel.deliver({} as never)).toEqual({ externalId: null });
    }
  });
});
