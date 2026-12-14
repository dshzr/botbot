import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE, formatDateTime } from "./attendants";

describe("formatDateTime", () => {
  const iso = "2026-12-14T15:30:00Z";

  it("usa o fuso do workspace", () => {
    expect(formatDateTime(iso, "America/Sao_Paulo")).toBe("14/12/2026, 12:30");
    expect(formatDateTime(iso, "America/Manaus")).toBe("14/12/2026, 11:30");
    expect(formatDateTime(iso, "Asia/Tokyo")).toBe("15/12/2026, 00:30");
  });

  it("padrão America/Sao_Paulo; fuso inválido cai no padrão", () => {
    expect(DEFAULT_TIME_ZONE).toBe("America/Sao_Paulo");
    expect(formatDateTime(iso)).toBe("14/12/2026, 12:30");
    expect(formatDateTime(iso, "Nao/Existe")).toBe("14/12/2026, 12:30");
  });

  it("null → Nunca; data inválida → —", () => {
    expect(formatDateTime(null, "America/Manaus")).toBe("Nunca");
    expect(formatDateTime("x", "America/Manaus")).toBe("—");
  });
});
