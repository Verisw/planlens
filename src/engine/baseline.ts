import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { matcherOf, matchGlob } from "./glob.js";
import { findMarkdownPlan } from "./markdownFallback.js";
import { projectCommand } from "./selfCommand.js";
import type { ProjectSnapshot } from "./workspace.js";

export interface Baseline {
  /** Folders with a manifest of their own, not the project folder itself. */
  packages: Array<{ path: string; name: string; manifest: string }>;
  /** Changed most often in the last 90 days, most often first. Only shown, never used to group anything. */
  hotFiles: Array<{ path: string; commits: number }>;
  /** Commands the project already has. Never run by this scan. */
  commands: Array<{
    command: string;
    /** What it executes, as the project defines it. */
    runs: string;
    from: string;
    /** It rewrites files, so it must not run by itself. */
    changesFiles: boolean;
  }>;
  /** Rule files of the AI tools, which each tool reads by itself. */
  ruleFiles: string[];
  fileCount: number;
}

/** A plan in Markdown the owner can go on with, as long as there is no other. */
export interface OfferedPlan {
  path: string;
  tasks: number;
  /** Takes it over. */
  command: string;
}

/** What nothing on the page speaks of yet. */
export interface Uncovered {
  /** Number of files that are on no card. */
  uncovered: number;
  /** Folders without any older file that touch no card, those with the most files first. */
  newFolders: string[];
}

type Command = Baseline["commands"][number];
/** A script or make target, and the others of the same file that it runs. */
type Targets = Map<string, { runs: string; calls: string[] }>;

const execFileAsync = promisify(execFile);
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const LOG_TIMEOUT_MS = 5_000;
const MAX_FILES_PER_COMMIT = 20;
const MAX_HOT_FILES = 10;
const MAX_RULE_FILES = 20;
const MAX_NEW_FOLDERS = 5;

const MANIFESTS = [
  "package.json",
  "pyproject.toml",
  "go.mod",
  "Cargo.toml",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
];
const COMMAND_NAMES = ["test", "build", "lint", "check", "typecheck", "type-check"];
const LOCK_MANAGERS: Array<[lock: string, manager: string]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
];
const LOCK_FILE_RE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|bun\.lockb|go\.sum|[^/]*\.lock)$/;
const RULE_FILE_RE =
  /(^|\/)(AGENTS\.md|CLAUDE\.md|GEMINI\.md|NOTES\.md|\.cursorrules|\.windsurfrules|\.github\/copilot-instructions\.md|\.cursor\/rules\/[^/]+)$/;
const REWRITE_FLAG_RE = /--(?:fix|write)(?![\w-])|\b(?:prettier|biome|gofmt)\b.*\s-w(?=\s|=|$)/;
/** `format` as something to run, not `--format=json` or the name `format:check`. */
const FORMAT_RE = /(?<![\w-])format(?![\w:.=/-])/;

async function git(root: string, args: string[], timeout?: number): Promise<string> {
  const { stdout } = await execFileAsync(
    "git",
    ["-c", "core.quotepath=false", "-c", "diff.relative=false", ...args],
    { cwd: root, maxBuffer: MAX_BUFFER_BYTES, encoding: "utf8", timeout },
  );
  return stdout;
}

/** Files of the project folder, relative to it. Empty without git. */
export async function listFiles(root: string): Promise<Set<string>> {
  try {
    const [all, deleted] = await Promise.all(
      [["--cached", "--others", "--exclude-standard"], ["--deleted"]].map(async (which) =>
        (await git(root, ["ls-files", "-z", ...which])).split("\0").filter(Boolean),
      ),
    );
    const files = new Set(all.filter((file) => !/(^|\/)\.planlens\//.test(file)));
    for (const file of deleted) files.delete(file);
    return files;
  } catch {
    return new Set();
  }
}

/** The files of the project folder at one commit, relative to it. They never change, so they stay. */
const committed = new Map<string, Promise<ReadonlySet<string>>>();

export function listFilesAt(root: string, commit: string): Promise<ReadonlySet<string>> {
  const key = `${root}\n${commit}`;
  const known = committed.get(key);
  if (known) return known;
  const files = git(root, ["ls-tree", "-r", "-z", "--name-only", commit]).then(
    (out) => new Set(out.split("\0").filter(Boolean)),
  );
  // Only the start of the plan is asked for, which seldom moves.
  committed.clear();
  committed.set(key, files);
  files.catch(() => committed.delete(key));
  return files;
}

async function readText(root: string, file: string): Promise<string> {
  return readFile(path.join(root, file), "utf8").catch(() => "");
}

function parseJson(text: string): { name?: unknown; scripts?: Record<string, unknown> } {
  try {
    return (JSON.parse(text) as object | null) ?? {};
  } catch {
    return {};
  }
}

async function manifestName(root: string, file: string): Promise<string | undefined> {
  const manifest = path.posix.basename(file);
  if (manifest === "package.json") {
    const { name } = parseJson(await readText(root, file));
    return typeof name === "string" && name ? name : undefined;
  }
  const pattern =
    manifest === "go.mod"
      ? /^module\s+"?([^\s"]+)/m
      : manifest.endsWith(".toml")
        ? /^\s*name\s*=\s*["']([^"']+)/m
        : undefined;
  return pattern?.exec(await readText(root, file))?.[1];
}

async function findPackages(root: string, files: Set<string>): Promise<Baseline["packages"]> {
  const byFolder = new Map<string, string>();
  for (const manifest of MANIFESTS) {
    for (const file of files) {
      const folder = path.posix.dirname(file);
      if (path.posix.basename(file) === manifest && folder !== "." && !byFolder.has(folder)) {
        byFolder.set(folder, manifest);
      }
    }
  }
  return Promise.all(
    [...byFolder]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(async ([folder, manifest]) => ({
        path: folder,
        name: (await manifestName(root, `${folder}/${manifest}`)) ?? path.posix.basename(folder),
        manifest,
      })),
  );
}

async function findHotFiles(root: string, files: Set<string>): Promise<Baseline["hotFiles"]> {
  let log: string;
  let prefix: string;
  try {
    prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
    log = await git(
      root,
      [
        "log",
        "--since=90.days.ago",
        "--no-merges",
        "--no-show-signature",
        "--name-only",
        "-z",
        "--format=%x01",
      ],
      LOG_TIMEOUT_MS,
    );
  } catch {
    return [];
  }
  const counts = new Map<string, number>();
  for (const commit of log.split("\x01")) {
    // Counted over the whole repository: a sweeping change says nothing about any one file.
    const changed = commit.split(/[\0\n]/).filter(Boolean);
    if (changed.length > MAX_FILES_PER_COMMIT) continue;
    for (const full of changed) {
      if (!full.startsWith(prefix)) continue;
      const file = full.slice(prefix.length);
      if (files.has(file) && !LOCK_FILE_RE.test(file)) {
        counts.set(file, (counts.get(file) ?? 0) + 1);
      }
    }
  }
  return [...counts]
    .map(([file, commits]) => ({ path: file, commits }))
    .sort((a, b) => b.commits - a.commits || a.path.localeCompare(b.path))
    .slice(0, MAX_HOT_FILES);
}

function rewritesFiles(targets: Targets, name: string, seen = new Set<string>()): boolean {
  const target = targets.get(name);
  if (!target || seen.has(name)) return false;
  seen.add(name);
  return (
    target.runs
      .split(/&&|\|\||[;|\n]/)
      .some(
        (part) => REWRITE_FLAG_RE.test(part) || (FORMAT_RE.test(part) && !part.includes("--check")),
      ) || target.calls.some((call) => rewritesFiles(targets, call, seen))
  );
}

function commandsOf(targets: Targets, from: string, invoke: (name: string) => string): Command[] {
  return COMMAND_NAMES.flatMap((name) => {
    const target = targets.get(name);
    if (!target || target.runs.includes("no test specified")) return [];
    return [
      {
        command: invoke(name),
        runs: target.runs,
        from,
        changesFiles: rewritesFiles(targets, name),
      },
    ];
  });
}

function packageScripts(text: string): Targets {
  const scripts = Object.entries(parseJson(text).scripts ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );
  const names = scripts.map(([name]) => name);
  return new Map(
    scripts.map(([name, runs]) => {
      const asked = [
        ...runs.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?\s+)?([\w:.-]+)/g),
      ].map((match) => match[1]);
      for (const match of runs.matchAll(/\b(?:run-s|run-p|npm-run-all)\b([^;&|]*)/g)) {
        asked.push(...match[1].split(/\s+/).map((word) => word.replace(/["']/g, "")));
      }
      // The package manager runs these two around a script without being asked.
      const calls = [`pre${name}`, `post${name}`];
      for (const pattern of asked) calls.push(...names.filter((n) => matchGlob(pattern, n)));
      return [name, { runs, calls }];
    }),
  );
}

function makeTargets(text: string): Targets {
  const targets = new Map<string, { recipe: string[]; needs: string[] }>();
  let current: Array<{ recipe: string[]; needs: string[] }> = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("\t")) {
      for (const target of current) target.recipe.push(line.trim().replace(/^[@+-]+/, ""));
      continue;
    }
    if (!line.trim() || line.startsWith("#")) continue;
    const rule = /^([^\s:=#][^:=#]*)::?(?!=)([^#]*)/.exec(line);
    current = [];
    if (!rule) continue;
    const [needs, inline] = rule[2].split(";");
    for (const name of rule[1].trim().split(/\s+/)) {
      const target = targets.get(name) ?? { recipe: [], needs: [] };
      target.needs.push(...needs.split(/\s+/).filter(Boolean));
      if (inline?.trim()) target.recipe.push(inline.trim());
      targets.set(name, target);
      current.push(target);
    }
  }
  return new Map(
    [...targets].map(([name, { recipe, needs }]) => {
      const runs = recipe.length > 0 ? recipe : needs.map((need) => `make ${need}`);
      const made = recipe.join("\n").matchAll(/(?:\bmake|\$\(MAKE\))\s+([\w.-]+)/g);
      return [name, { runs: runs.join("; "), calls: [...needs, ...[...made].map((m) => m[1])] }];
    }),
  );
}

async function findCommands(root: string, files: Set<string>): Promise<Command[]> {
  const commands: Command[] = [];
  if (files.has("package.json")) {
    const manager = LOCK_MANAGERS.find(([lock]) => files.has(lock))?.[1] ?? "npm";
    commands.push(
      ...commandsOf(packageScripts(await readText(root, "package.json")), "package.json", (name) =>
        // `bun test` would start bun's own test runner instead of the script.
        name === "test" && manager !== "bun" ? `${manager} test` : `${manager} run ${name}`,
      ),
    );
  }
  if (files.has("Makefile")) {
    const targets = makeTargets(await readText(root, "Makefile"));
    commands.push(...commandsOf(targets, "Makefile", (name) => `make ${name}`));
  }
  const fixed = (command: string, from: string) =>
    commands.push({ command, runs: command, from, changesFiles: false });
  if (files.has("Cargo.toml")) fixed("cargo test", "Cargo.toml");
  if (files.has("go.mod")) fixed("go test ./...", "go.mod");
  const pytest =
    ["pytest.ini", "conftest.py"].find((file) => files.has(file)) ??
    (files.has("pyproject.toml") &&
    (await readText(root, "pyproject.toml")).includes("[tool.pytest")
      ? "pyproject.toml"
      : undefined);
  if (pytest) fixed("pytest", pytest);
  return commands;
}

export function emptyBaseline(): Baseline {
  return { packages: [], hotFiles: [], commands: [], ruleFiles: [], fileCount: 0 };
}

/** `a/b/c.ts` lies in `a` and `a/b`. */
const foldersOf = (file: string): string[] =>
  Array.from(file.matchAll(/\//g), ({ index }) => file.slice(0, index));

type CardedProject = Pick<ProjectSnapshot, "nodes" | "cards" | "git">;

function findUncovered(all: Set<string>, { nodes, cards, git }: CardedProject): Uncovered {
  const files = [...all];
  const patterns = [
    ...nodes.flatMap((n) => n.expectedFiles),
    ...cards.areas.flatMap((a) => a.paths),
  ];
  const isOnCard = matcherOf(patterns);
  const added = new Set(
    git.files
      .filter(({ status }) => status === "added" || status === "untracked")
      .map((file) => file.path),
  );
  const older = files.filter((file) => !added.has(file));
  // The patterns as well: what a card names may not be there yet.
  const known = new Set([...older, ...patterns, ...files.filter(isOnCard)].flatMap(foldersOf));

  const loose = files.filter((file) => !isOnCard(file));
  const counts = new Map<string, number>();
  for (const file of loose) {
    const folder = foldersOf(file).find((item) => !known.has(item));
    if (folder !== undefined) counts.set(folder, (counts.get(folder) ?? 0) + 1);
  }
  const newFolders = [...counts]
    .sort(([a, m], [b, n]) => n - m || a.localeCompare(b))
    .slice(0, MAX_NEW_FOLDERS)
    .map(([folder]) => folder);
  return { uncovered: loose.length, newFolders };
}

/** A first look at a repository that exists already: reads only, runs none of its commands. */
export const readBaseline = async (root: string): Promise<Baseline> =>
  scan(root, await listFiles(root));

function offerPlan(root: string): OfferedPlan | undefined {
  const found = findMarkdownPlan(root);
  const tasks = found?.open.nodes.length ?? 0;
  if (!found || tasks === 0) return undefined;
  return { path: found.path, tasks, command: projectCommand("init --from-plan", root) };
}

/** The same for a project that has cards by now. */
export async function readProjectBaseline(
  root: string,
  project: CardedProject,
): Promise<Baseline & Uncovered & { plan?: OfferedPlan }> {
  const files = await listFiles(root);
  const plan = project.nodes.length === 0 ? offerPlan(root) : undefined;
  return {
    ...(await scan(root, files)),
    ...findUncovered(files, project),
    ...(plan ? { plan } : {}),
  };
}

async function scan(root: string, files: Set<string>): Promise<Baseline> {
  if (files.size === 0) return emptyBaseline();
  const [packages, hotFiles, commands] = await Promise.all([
    findPackages(root, files),
    findHotFiles(root, files),
    findCommands(root, files),
  ]);
  const depth = (file: string) => file.split("/").length;
  const ruleFiles = [...files]
    .filter((file) => RULE_FILE_RE.test(file))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b))
    .slice(0, MAX_RULE_FILES);
  return { packages, hotFiles, commands, ruleFiles, fileCount: files.size };
}
