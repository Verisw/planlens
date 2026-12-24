import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    compiledDir: string;
  }
}

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Compiles src/ into a throwaway package root for the tests that start the CLI
 * or several processes. dist/ may be an older build, and rebuilding it here
 * would disturb a PlanLens server that is running from it.
 */
export default function setup(project: TestProject): () => void {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "planlens-build-")));
  const compiledDir = path.join(root, "dist");
  const compile = () => {
    const tsc = path.join(pkgRoot, "node_modules", "typescript", "bin", "tsc");
    execFileSync(process.execPath, [tsc, "--outDir", compiledDir], {
      cwd: pkgRoot,
      stdio: "inherit",
    });
  };
  const cleanup = () => rmSync(root, { recursive: true, force: true });

  try {
    compile();
    // The CLI looks for these beside its own build directory
    copyFileSync(path.join(pkgRoot, "package.json"), path.join(root, "package.json"));
    for (const name of ["dist-ui", "mac", "templates", "node_modules"]) {
      symlinkSync(path.join(pkgRoot, name), path.join(root, name), "junction");
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  project.provide("compiledDir", compiledDir);
  project.onTestsRerun(compile);
  return cleanup;
}
