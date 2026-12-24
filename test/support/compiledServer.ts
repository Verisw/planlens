import path from "node:path";
import { pathToFileURL } from "node:url";
import { inject } from "vitest";

/**
 * Attaching a project starts the CLI that sits beside the running server, so
 * tests that do it need a server from this build. One loaded from src/ would
 * fall back to dist/, which may be older or missing.
 */
export const { startServer } = (await import(
  pathToFileURL(path.join(inject("compiledDir"), "server", "httpServer.js")).href
)) as typeof import("../../src/server/httpServer.js");
