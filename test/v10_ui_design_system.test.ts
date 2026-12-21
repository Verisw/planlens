import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateBlueprint } from "../src/engine/schema.js";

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

describe("v1.0 UI design system and live DAG polish", () => {
  it("validates workspace blueprint keeps all 6 original nodes and adds ui-visual-polish with lineage and tryIt", () => {
    const bpPath = path.join(repoRoot, ".planlens", "blueprint.json");
    const raw = JSON.parse(readFileSync(bpPath, "utf8"));
    const bp = validateBlueprint(raw);

    const nodeIds = new Set(bp.nodes.map((n) => n.id));
    for (const originalId of [
      "blueprint-protocol",
      "reality-check-engine",
      "local-server-cli",
      "visual-workbench-ui",
      "ai-runner-dispatch",
      "fleet-orca-cockpit",
    ]) {
      expect(nodeIds.has(originalId)).toBe(true);
    }

    const polishNode = bp.nodes.find((n) => n.id === "ui-visual-polish");
    expect(polishNode).toBeDefined();
    expect(polishNode?.origin?.kind).toBe("requirement");
    expect(polishNode?.origin?.sourceRef).toContain("req-1797777395453-bcc2f5");
    expect(polishNode?.assumptions?.length).toBeGreaterThanOrEqual(1);
    expect(polishNode?.tryIt?.presets?.length).toBeGreaterThanOrEqual(2);

    const incomingFrom = new Set(
      bp.edges.filter((e) => e.to === "ui-visual-polish").map((e) => e.from),
    );
    expect(incomingFrom.has("visual-workbench-ui")).toBe(true);
    expect(incomingFrom.has("ai-runner-dispatch")).toBe(true);
    expect(incomingFrom.has("fleet-orca-cockpit")).toBe(true);
  });

  it("declares Geist fonts, favicon, meta description, semantic typography classes, and weighted motion", () => {
    const html = readFileSync(path.join(planlensRoot, "ui", "index.html"), "utf8");
    expect(html).toContain("Geist");
    expect(html).toContain("Geist+Mono");
    expect(html).toContain('name="description"');
    expect(html).toContain('rel="icon"');
    expect(html).toContain("image/svg+xml");

    const css = readFileSync(path.join(planlensRoot, "ui", "src", "index.css"), "utf8");
    for (const tokenClass of [".heading-6", ".title-4", ".body-6", ".button-sm", ".caption-4"]) {
      expect(css).toContain(tokenClass);
    }
    expect(css).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain("background-image: none");
  });

  it("enforces zero single-sided card borders, zero arbitrary pixel font sizes, zero gradients, and zero ultra-bold/italic classes across UI TSX", () => {
    const uiSrcDir = path.join(planlensRoot, "ui", "src");
    const tsxFiles = walkTsxFiles(uiSrcDir);
    expect(tsxFiles.length).toBeGreaterThanOrEqual(7);

    for (const file of tsxFiles) {
      const rel = path.relative(planlensRoot, file);
      const text = readFileSync(file, "utf8");

      expect(text, `${rel} must not use borderLeftWidth`).not.toMatch(/borderLeftWidth/);
      expect(text, `${rel} must not use arbitrary px font sizes`).not.toMatch(
        /text-\[\d+(?:\.\d+)?px\]/,
      );
      expect(text, `${rel} must not use background gradients`).not.toMatch(/bg-gradient-/);
      expect(text, `${rel} must not use ultra-bold font weights`).not.toMatch(
        /\bfont-(?:black|extrabold)\b/,
      );
      const cleaned = text.replace(/font-style:\s*normal/g, "").replace(/\/\/.*$/gm, "");
      expect(cleaned, `${rel} must not use italic class`).not.toMatch(/\bitalic\b/);
    }
  });
});
