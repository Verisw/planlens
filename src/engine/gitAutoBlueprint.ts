import path from "node:path";
import type { ChangedFileInfo, GitSnapshot } from "./gitInspector.js";
import type { Blueprint, BlueprintNode } from "./schema.js";

function isPlanlensInternal(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return norm === ".planlens" || norm.startsWith(".planlens/");
}

function getModuleGroupKey(filePath: string): string {
  const norm = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  const parts = norm.split("/");
  if (parts.length <= 1) return "(root)";
  const dirParts = parts.slice(0, -1);
  return dirParts.slice(0, 2).join("/");
}

function slugifyGroup(key: string): string {
  if (key === "(root)") return "root";
  const slug = key
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "module";
}

export function buildGitAutoBlueprint(git: GitSnapshot, cwd: string): Blueprint {
  const groups = new Map<string, ChangedFileInfo[]>();

  for (const file of git.files) {
    if (isPlanlensInternal(file.path)) continue;
    const key = getModuleGroupKey(file.path);
    const list = groups.get(key);
    if (list) {
      list.push(file);
    } else {
      groups.set(key, [file]);
    }
  }

  const usedIds = new Set<string>();
  const nodes: BlueprintNode[] = [];
  const sortedEntries = Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b));

  for (const [groupKey, files] of sortedEntries) {
    const baseId = slugifyGroup(groupKey);
    let id = baseId;
    let counter = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${counter}`;
      counter += 1;
    }
    usedIds.add(id);

    const totalAdds = files.reduce((sum, f) => sum + f.additions, 0);
    const totalDels = files.reduce((sum, f) => sum + f.deletions, 0);
    const title = groupKey === "(root)" ? "Root Files" : groupKey;
    const fileWord = files.length === 1 ? "changed file" : "changed files";

    nodes.push({
      id,
      title,
      summary: `${files.length} ${fileWord} (+${totalAdds} / -${totalDels})`,
      expectedFiles: files.map((f) => f.path),
    });
  }

  return {
    version: "1",
    title: path.basename(cwd) || "Workspace Changes",
    baseRef: git.baseRef,
    createdAt: new Date().toISOString(),
    source: "git-auto",
    nodes,
    edges: [],
  };
}
