import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const pkgRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: path.resolve(pkgRoot, "ui"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(pkgRoot, "dist-ui"),
    emptyOutDir: true,
  },
  test: {
    root: pkgRoot,
    include: ["test/**/*.test.ts"],
  },
});
