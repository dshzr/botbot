import { describe, expect, it } from "vitest";
import { VERSION } from "../src/index";

describe("core", () => it("exporta a versão", () => expect(VERSION).toBe("0.1.0")));
