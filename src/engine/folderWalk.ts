import { type Dirent, readdirSync } from "node:fs";
import path from "node:path";

const MAX_DEPTH = 3;
const MAX_FOLDERS = 2_000;
const SKIPPED_FOLDERS = new Set(["node_modules", "dist", "build", "vendor", "target", "coverage"]);

/** Wanted entries in the upper levels of a checkout, leaving out hidden and generated folders. */
export function findNearTop(top: string, wanted: (entry: Dirent) => boolean): string[] {
  const found: string[] = [];
  let level = [top];
  let visited = 0;
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const folder of level) {
      if (++visited > MAX_FOLDERS) return found;
      let entries: Dirent[];
      try {
        entries = readdirSync(folder, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = path.join(folder, entry.name);
        if (wanted(entry)) found.push(full);
        else if (
          entry.isDirectory() &&
          !entry.name.startsWith(".") &&
          !SKIPPED_FOLDERS.has(entry.name)
        ) {
          next.push(full);
        }
      }
    }
    level = next;
  }
  return found;
}
