import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: { environment: "node", maxWorkers: 2, hookTimeout: 120_000, testTimeout: 30_000, include: ["src/**/*.test.ts", "tests/**/*.test.ts"] },
});
