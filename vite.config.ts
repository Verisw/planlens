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
    // The build goes into the temporary folder, so that comes first.
    globalSetup: ["tempFolder.ts", "compile.ts"].map((file) =>
      path.resolve(pkgRoot, "test", "support", file),
    ),
    // compile.ts builds outside this package, where Vite refuses to load files.
    // Node imports that build itself, the same way it runs for users.
    setupFiles: ["worker.ts", "origin.ts"].map((file) =>
      path.resolve(pkgRoot, "test", "support", file),
    ),
    server: { deps: { external: [/\/planlens-build-[^/]+\/dist\//] } },
    // Integration tests spawn many git/node processes (~2s alone, ~5s when the
    // machine is busy), so the 5s default produces false timeouts.
    testTimeout: 60_000,
    // The same goes for what they prepare.
    hookTimeout: 60_000,
    env: {
      // Keep tests hermetic: never call the developer's real Orca CLI. Tests that
      // need Orca point this at their own stand-in executable.
      ORCA_CLI_COMMAND: path.resolve(pkgRoot, "test", "no-orca-in-tests"),
      // Nor does it matter in which AI session somebody runs them.
      CLAUDE_CODE_ENTRYPOINT: "",
      CLAUDE_PROJECT_DIR: "",
      GEMINI_PROJECT_DIR: "",
      ORCA_TERMINAL_HANDLE: "",
      PLANLENS_DISPATCH: "",
    },
  },
});
