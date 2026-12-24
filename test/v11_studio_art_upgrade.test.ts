import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { resolveInitialTheme, THEME_STORAGE_KEY } from "../ui/src/theme.js";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const planlensRoot = path.resolve(testDir, "..");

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

  it("ships spatial DAG studio canvas, Command Palette, the strip over all projects, and theme toggle", () => {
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
    expect(fleet).toContain("t.fleetProjects");
    expect(fleet).toContain("t.homeNow");
    expect(fleet).toContain("t.fleetBroken");

    const app = readFileSync(path.join(planlensRoot, "ui", "src", "App.tsx"), "utf8");
    expect(app).toContain("CommandPalette");
    expect(app).toContain("handleToggleTheme");
    expect(app).toContain("cmdPaletteOpen");
  });
});
