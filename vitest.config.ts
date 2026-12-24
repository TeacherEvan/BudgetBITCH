import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react-swc";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));

// jsdom forks are memory-heavy: 4 of them on a 3 GB box thrash and blow the
// 5 s default timeout (38 phantom failures). Scale workers to the machine.
const cpuCount = os.availableParallelism?.() ?? os.cpus().length;
const memoryGb = os.totalmem() / 1024 ** 3;
const maxWorkers = Math.max(1, Math.min(4, cpuCount, Math.floor(memoryGb / 1.5)));

export default defineConfig({
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.{test,spec}.{ts,tsx}", "tests/**/*.{test,spec}.{ts,tsx}", "scripts/**/*.{test,spec}.{mjs,js,ts}"],
    exclude: ["tests/e2e/**", "node_modules/**", ".next/**", "convex/**"],
    pool: "forks",
    maxWorkers,
  },
  resolve: {
    alias: {
      "@": path.resolve(currentDirectory, "./src"),
    },
  },
  plugins: [react({ tsDecorators: true })],
});
