import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { isEntrypoint } from "../src/migrate.ts";

describe("isEntrypoint (guarda do `pnpm db:migrate`)", () => {
  it("caminho com espaço e acento ainda é reconhecido como entrada", () => {
    const path = "/Users/joão/Meus Projetos/botbot/packages/db/src/migrate.ts";
    expect(isEntrypoint(pathToFileURL(path).href, path)).toBe(true);
  });

  it("outro arquivo ou sem argv[1] → false", () => {
    const path = "/srv/botbot/packages/db/src/migrate.ts";
    expect(isEntrypoint(pathToFileURL(path).href, "/srv/botbot/outro.ts")).toBe(false);
    expect(isEntrypoint(pathToFileURL(path).href, undefined)).toBe(false);
  });
});
