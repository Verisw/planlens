import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const planlensRoot = path.resolve(testDir, "..");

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
  it("asks no other server for anything, its fonts included", () => {
    const files = ["ui/index.html", "ui/src/index.css"];
    for (const file of files) {
      const text = readFileSync(path.join(planlensRoot, file), "utf8");
      const addresses = text.match(/https?:\/\/[^\s"')]+/g) ?? [];
      // The name of a format, which nobody opens.
      expect(addresses.filter((it) => !it.startsWith("http://www.w3.org/"))).toEqual([]);
    }
    const css = readFileSync(path.join(planlensRoot, "ui", "src", "index.css"), "utf8");
    const fonts = [...css.matchAll(/url\("\.\/(fonts\/[^"]+)"\)/g)].map(([, file]) => file!);
    expect(fonts).toHaveLength(2);
    for (const file of fonts) {
      const font = readFileSync(path.join(planlensRoot, "ui", "src", file));
      expect(font.subarray(0, 4).toString("latin1")).toBe("wOF2");
    }
  });

  it("declares favicon, meta description, semantic typography classes, and weighted motion", () => {
    const html = readFileSync(path.join(planlensRoot, "ui", "index.html"), "utf8");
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
