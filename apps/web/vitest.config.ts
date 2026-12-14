import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "@botbot/web",
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
