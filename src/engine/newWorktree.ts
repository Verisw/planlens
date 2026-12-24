import { execFileSync } from "node:child_process";
import path from "node:path";
import { listHookInstalls, planHookFiles, writeHookFiles } from "./hookInstall.js";
import { maskKnownSecrets } from "./knownSecrets.js";
import { findProjectRoot, realFolder } from "./projectRoot.js";
import { buildResumeBrief, renderNewWorktreeBrief } from "./resume.js";

function sharedGitFolder(folder: string): string | null {
  try {
    const dir = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd: folder,
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return realFolder(path.resolve(folder, dir));
  } catch {
    return null;
  }
}

/**
 * The project whose memory belongs in a new worktree of the repository at `repoPath`. The
 * workbench can create worktrees of any repository, so its own project is often the wrong one.
 */
export function findMemorySource(cwd: string, repoPath: string): string | null {
  const shared = sharedGitFolder(repoPath);
  if (shared && shared === sharedGitFolder(cwd)) return cwd;
  return findProjectRoot(repoPath);
}

/**
 * The agent starts together with the worktree, before any hook can be installed there, so its
 * instructions carry the memory. Hooks for the whole computer send it once more: that costs some
 * room, while guessing wrongly who already has it would leave a session without any. The tag keeps
 * the recorded rules from being taken for new words of the owner.
 */
export async function addProjectMemory(
  prompt: string,
  source: string,
  opts: { locale: "zh" | "en"; planPath?: string },
): Promise<string> {
  const memory = renderNewWorktreeBrief(await buildResumeBrief(source, opts), opts.locale);
  const marked = memory && `<planlens-memory>\n${memory}\n</planlens-memory>`;
  return maskKnownSecrets(source, [prompt, marked].filter(Boolean).join("\n\n---\n\n"));
}

/** Gives later sessions in the new worktree the hooks that `source` has. */
export function copyHookInstalls(source: string, target: string): void {
  const covered = new Set(
    listHookInstalls(target)
      .filter((state) => state.installed && !state.outdated)
      .map((state) => state.terminal),
  );
  const missing = listHookInstalls(source)
    .filter((state) => state.installed === "project" && !covered.has(state.terminal))
    .map((state) => state.terminal);
  // AGENTS.md is a shared file: changing it would put an edit nobody made into the new branch.
  const files = planHookFiles(target, missing, { scope: "project", agentsMd: false });
  writeHookFiles(target, files, "project");
}
