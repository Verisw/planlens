import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

type Row = Record<string, unknown>;

/** What a stand-in for Orca knows. The names are those that Orca 1.4 answers with. */
export interface OrcaBook {
  runs?: Row[];
  tasks?: Row[];
  workers?: Row[];
  terminals?: Row[];
  repos?: Row[];
  /** To this it only answers when nobody waits any more. */
  slow?: string;
}

/** A stand-in for the command of Orca that answers from a book, and fails without one. */
export function createOrca(): { command: string; write(book: OrcaBook): void; remove(): void } {
  const folder = mkdtempSync(path.join(os.tmpdir(), "planlens-orca-"));
  const command = path.join(folder, "orca.mjs");
  const file = path.join(folder, "book.json");
  writeFileSync(
    command,
    `#!/usr/bin/env node
import { readFileSync } from "node:fs";
const args = process.argv.slice(2);
const valueOf = (flag) => args[args.indexOf(flag) + 1];
const { runs = [], tasks = [], workers = [], terminals = [], repos = [], slow } =
  JSON.parse(readFileSync(${JSON.stringify(file)}, "utf8"));
const answers = {
  "orchestration run-list": () => ({ runs }),
  "orchestration worker-list": () => ({ workers }),
  "orchestration task-list": () => ({ tasks: tasks.filter((t) => t.run_id === valueOf("--run")) }),
  "orchestration dispatch-show": () => ({ dispatch: tasks.find((t) => t.id === valueOf("--task")) }),
  "status --json": () => ({ app: { running: true }, runtime: { state: "ready" } }),
  "worktree list": () => ({ worktrees: [] }),
  "terminal list": () => ({ terminals }),
  "repo list": () => ({ repos }),
};
const question = args.slice(0, 2).join(" ");
if (question === slow) await new Promise((resolve) => setTimeout(resolve, 30_000));
const answer = answers[question];
console.log(JSON.stringify(answer ? { ok: true, result: answer() } : { ok: false, error: "unknown" }));
`,
  );
  chmodSync(command, 0o755);
  const write = (book: OrcaBook) => writeFileSync(file, JSON.stringify(book));
  return { command, write, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
