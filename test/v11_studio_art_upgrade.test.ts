import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateBlueprint } from "../src/engine/schema.js";
import { resolveInitialTheme, THEME_STORAGE_KEY } from "../ui/src/theme.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const planlensRoot = path.resolve(testDir, "..");
const repoRoot = path.resolve(planlensRoot, "..");

function walkTsxFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsxFiles(full));
    } else if (entry.name.endsWith(".tsx")) {
      results.push(full);
    }
  }
  return results;
}

describe("v1.1 Obsidian Studio art-direction upgrade", () => {
  it("resolves theme defaulting to dark Obsidian Studio and honoring explicit light preference", () => {
    expect(THEME_STORAGE_KEY).toBe("planlens:theme");
    expect(resolveInitialTheme()).toBe("dark");
    expect(resolveInitialTheme(null)).toBe("dark");
    expect(resolveInitialTheme("invalid")).toBe("dark");
    expect(resolveInitialTheme("dark")).toBe("dark");
    expect(resolveInitialTheme("light")).toBe("light");
  });

  it("defines dual-theme CSS tokens, B4 dark backgrounds, and reduced-motion edge flow", () => {
    const css = readFileSync(path.join(planlensRoot, "ui", "src", "index.css"), "utf8");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain('[data-theme="light"]');
    expect(css).toContain("--pl-canvas: #000000");
    expect(css).toContain("--pl-surface: #181818");
    expect(css).toContain("--pl-surface-elevated: #1f1f1f");
    expect(css).toContain("--pl-surface-hover: #272727");
    expect(css).toContain("--pl-surface-active: #313131");
    expect(css).toContain("--pl-surface-inset: #131209");
    expect(css).toContain(".studio-card");
    expect(css).toContain(".studio-hud");
    expect(css).toContain(".edge-flow-active");
    expect(css).toContain("background-image: none");
    expect(css).toContain("prefers-reduced-motion");

    const html = readFileSync(path.join(planlensRoot, "ui", "index.html"), "utf8");
    expect(html).toContain('data-theme="dark"');
    expect(html).toContain("planlens:theme");
  });

  it("ships spatial DAG studio canvas, Command Palette, Fleet KPI strip, and theme toggle", () => {
    const graph = readFileSync(
      path.join(planlensRoot, "ui", "src", "components", "BlueprintGraph.tsx"),
      "utf8",
    );
    expect(graph).toContain("blueprint-major-grid");
    expect(graph).toContain("edge-flow-active");
    expect(graph).toContain("studio-hud");
    expect(graph).toContain("handleFitToView");
    expect(graph).toContain("ports-");

    const palette = readFileSync(
      path.join(planlensRoot, "ui", "src", "components", "CommandPalette.tsx"),
      "utf8",
    );
    expect(palette).toContain("cmdPalettePlaceholder");
    expect(palette).toContain("ArrowDown");
    expect(palette).toContain("⌘K");

    const fleet = readFileSync(
      path.join(planlensRoot, "ui", "src", "components", "FleetOverview.tsx"),
      "utf8",
    );
    expect(fleet).toContain("fleetKpiWorkspaces");
    expect(fleet).toContain("fleetKpiProgress");
    expect(fleet).toContain("fleetKpiHealth");

    const app = readFileSync(path.join(planlensRoot, "ui", "src", "App.tsx"), "utf8");
    expect(app).toContain("CommandPalette");
    expect(app).toContain("handleToggleTheme");
    expect(app).toContain("cmdPaletteOpen");
  });

  it("validates req-1797779755218-e3fcb1 in place with lineage, tryIt presets, assumptions, and zero TSX violations", () => {
    const bpPath = path.join(repoRoot, ".planlens", "blueprint.json");
    const raw = JSON.parse(readFileSync(bpPath, "utf8"));
    const bp = validateBlueprint(raw);

    const nodeIds = new Set(bp.nodes.map((n) => n.id));
    for (const id of [
      "blueprint-protocol",
      "reality-check-engine",
      "local-server-cli",
      "visual-workbench-ui",
      "ai-runner-dispatch",
      "fleet-orca-cockpit",
      "ui-visual-polish",
      "req-1797779755218-e3fcb1",
    ]) {
      expect(nodeIds.has(id), `missing node ${id}`).toBe(true);
    }

    const reqNode = bp.nodes.find((n) => n.id === "req-1797779755218-e3fcb1");
    expect(reqNode?.expectedFiles.length).toBeGreaterThanOrEqual(10);
    expect(reqNode?.verifyCmd).toBeTruthy();
    expect(reqNode?.tryIt?.presets?.length).toBeGreaterThanOrEqual(2);
    expect(reqNode?.assumptions?.length).toBeGreaterThanOrEqual(1);

    const incoming = new Set(
      bp.edges.filter((e) => e.to === "req-1797779755218-e3fcb1").map((e) => e.from),
    );
    expect(incoming.has("ui-visual-polish")).toBe(true);
    expect(incoming.has("visual-workbench-ui")).toBe(true);
    expect(incoming.has("fleet-orca-cockpit")).toBe(true);

    const tsxFiles = walkTsxFiles(path.join(planlensRoot, "ui", "src"));
    for (const file of tsxFiles) {
      const rel = path.relative(planlensRoot, file);
      const text = readFileSync(file, "utf8");
      expect(text, rel).not.toMatch(/borderLeftWidth/);
      expect(text, rel).not.toMatch(/text-\[\d+(?:\.\d+)?px\]/);
      expect(text, rel).not.toMatch(/bg-gradient-/);
      expect(text, rel).not.toMatch(/\bfont-(?:black|extrabold)\b/);
    }
  });
});
