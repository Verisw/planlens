import { setTimeout as delay } from "node:timers/promises";
import { nameOfTask } from "./foreignPrompt.js";
import { nameAgent } from "./hookInstall.js";
import { getOrcaSnapshot, normalizeFsPath, type OrcaTerminal, runOrcaJson } from "./orca.js";
import { redactSecrets } from "./secretPatterns.js";

/** Something that an agent has sent another one to do. */
export interface CrewTask {
  title: string;
  /** `waiting`: it is still to be sent out. `stopped`: whoever had it is gone, and gave no answer. */
  state: "waiting" | "running" | "done" | "failed" | "stopped";
  /** When it began, and when it ended for what is over. */
  at: string;
  /** What the agent said at its end. */
  result?: string;
  /** Terminal and folder of the one who does it. */
  terminal?: string;
  folder?: string;
}

/**
 * An agent that leads others, and what it has sent out. The owner talks to that one alone, so on
 * their own the others look like many things nobody has asked for. Orca keeps book of it.
 */
export interface Crew {
  /** The terminal of the one who leads. */
  lead: string;
  /** What kind of agent that is. */
  name: string;
  /** What the owner said to it last. */
  asked?: string;
  tasks: CrewTask[];
}

/** What ended before that is history. */
const FINISHED_LATELY_MS = 6 * 60 * 60 * 1000;
const MAX_RUNS = 6;
const LIMIT_MS = 3_000;
/** Several pages and the menu bar ask at the same time. */
const KEEP_MS = 10_000;
/** Nobody waits longer for it. What comes later is there for the next one who asks. */
const WAIT_MS = 2_000;
/** A computer that is too busy to answer in time will do so later. Until then the last answer holds. */
const HOLDS_MS = 2 * 60 * 1000;

type Row = Record<string, unknown>;
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");
const rowOf = (value: unknown): Row =>
  typeof value === "object" && value !== null ? (value as Row) : {};

/** What stands in the book that Orca keeps of all that agents have sent out. */
async function ask(args: string[], name: string): Promise<Row[]> {
  const { ok, result, error } = await runOrcaJson(["orchestration", ...args, "--json"], LIMIT_MS);
  if (!ok) throw new Error(error);
  const rows = result?.[name];
  return Array.isArray(rows) ? rows.map(rowOf) : [];
}

/** Orca writes some times without a zone, and means that of Greenwich. */
function toTime(value: unknown): number {
  const text = textOf(value);
  return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(text) ? text : `${text.replace(" ", "T")}Z`) || 0;
}

function readResult(value: unknown): { result?: string; hasFailed: boolean } {
  try {
    const { subject, outcome } = rowOf(JSON.parse(textOf(value)));
    const said = textOf(subject).replace(/\s+/g, " ").trim();
    return {
      ...(said ? { result: redactSecrets(said).slice(0, 200) } : {}),
      hasFailed: outcome === "failed",
    };
  } catch {
    return { hasFailed: false };
  }
}

const titleOf = ({ id, task_title, display_name, spec }: Row): string => {
  const name = nameOfTask(textOf(task_title) || textOf(display_name), textOf(spec));
  return redactSecrets(name.replace(/\s+/g, " ").trim()).slice(0, 120) || textOf(id);
};

interface Book {
  workers: Row[];
  terminals: OrcaTerminal[];
  /** Whether a place in Orca is in the project: `<repository>::<folder>`. */
  isHere(place: string): boolean;
}

/** With whether it belongs to the project, as far as that can be told. */
function readTask(
  task: Row,
  { workers, terminals, isHere }: Book,
): CrewTask & { isHere?: boolean } {
  // The latest first. One that was already there is given its task without becoming a worker.
  const own = workers.filter(({ taskId }) => taskId === task.id);
  const projection = rowOf(own[0]?.projection);
  const terminal = textOf(own[0]?.agentTerminalHandle) || textOf(task.assignee_handle);
  const sits = terminals.find(({ handle }) => handle === terminal);
  const place = textOf(rowOf(projection.workspace).id) || (sits?.worktreeId ?? "");
  const isGone = own[0] ? rowOf(projection.liveness).verdict === "exited" : !sits;
  // Whoever asks its lead something has its task blocked, and goes on with the answer.
  const isAsking = task.status === "blocked" && own[0]?.dispatchStatus === "dispatched";
  const { result, hasFailed } = readResult(task.result);
  const state = ((): CrewTask["state"] => {
    if (task.status === "completed") return hasFailed ? "failed" : "done";
    if (task.status === "failed") return "failed";
    if ((task.status === "dispatched" || isAsking) && !isGone) return "running";
    return terminal ? "stopped" : "waiting";
  })();
  const at = toTime(task.completed_at) || toTime(task.created_at);
  const folder = place.split("::").slice(1).join("::");
  return {
    title: titleOf(task),
    state,
    at: new Date(at).toISOString(),
    ...(result ? { result } : {}),
    ...(terminal ? { terminal } : {}),
    ...(folder ? { folder: normalizeFsPath(folder), isHere: isHere(place) } : {}),
  };
}

/** What somebody has to know of comes before what went well. */
const RANKS: Record<CrewTask["state"], number> = {
  running: 0,
  waiting: 1,
  stopped: 2,
  failed: 2,
  done: 3,
};

async function readCrews(folders: ReadonlySet<string>): Promise<Crew[]> {
  const [{ available, terminals, repos }, runs, workers] = await Promise.all([
    getOrcaSnapshot(),
    ask(["run-list", "--limit", "20", "--full"], "runs"),
    ask(["worker-list", "--limit", "100", "--full"], "workers"),
  ]);
  if (!available) throw new Error("Orca gives no answer");
  const isOwn = (folder: string) => folder !== "" && folders.has(normalizeFsPath(folder));
  const own = new Set(repos.filter((repo) => isOwn(repo.path)).map(({ id }) => id));
  // By the repository, because a worktree is often removed as soon as its work is merged.
  const isHere = (place: string) => {
    const [repo, ...folder] = place.split("::");
    return own.has(repo ?? "") || isOwn(folder.join("::"));
  };
  const book = { workers, terminals, isHere };
  const leadOf = (run: Row) => terminals.find(({ handle }) => handle === run.coordinator_handle);
  const isLedHere = (run: Row) => isHere(leadOf(run)?.worktreeId ?? "");
  const busy = new Set(
    workers
      .filter(({ projection }) => isHere(textOf(rowOf(rowOf(projection).workspace).id)))
      .map(({ runId }) => runId),
  );
  const wanted = runs.filter((run) => busy.has(run.id) || isLedHere(run)).slice(0, MAX_RUNS);
  const crews = new Map<string, Crew>();
  await Promise.all(
    wanted.map(async (run) => {
      const rows = await ask(["task-list", "--run", textOf(run.id), "--full"], "tasks");
      const known = leadOf(run);
      const tasks = rows
        .map((row) => readTask(row, book))
        .filter((task) => {
          // A lead can send work to several projects. What nobody has yet is where the lead is.
          if (!(task.isHere ?? isLedHere(run))) return false;
          if (task.state === "running") return true;
          // What is still to be sent out, nobody will send once the lead is gone.
          if (task.state === "waiting") return known !== undefined;
          return Date.now() - Date.parse(task.at) < FINISHED_LATELY_MS;
        })
        .map(({ isHere: _, ...task }) => task);
      if (tasks.length === 0) return;
      const [first = {}] = rows;
      const lead =
        textOf(run.coordinator_handle) ||
        textOf(first.created_by_terminal_handle) ||
        textOf(run.id);
      const name = nameAgent(known?.agentIdentity ?? "");
      const crew = crews.get(lead) ?? { lead, name, tasks: [] };
      crew.tasks.push(...tasks);
      crews.set(lead, crew);
    }),
  );
  const all = [...crews.values()];
  for (const { tasks } of all) {
    tasks.sort((a, b) => RANKS[a.state] - RANKS[b.state] || b.at.localeCompare(a.at));
  }
  const latest = ({ tasks }: Crew) => Math.max(...tasks.map(({ at }) => Date.parse(at)));
  return all.sort((a, b) => latest(b) - latest(a));
}

let last: { key: string; atMs: number; isOver: Promise<void> } | undefined;
let answer: { key: string; atMs: number; crews: Crew[] } | undefined;

/**
 * Those that lead work in one of these folders. In each what is being done comes first, then what is
 * still to be sent out, what went wrong, and what is done. None without Orca.
 */
export async function listCrews(folders: string[]): Promise<Crew[]> {
  const key = [process.env.ORCA_CLI_COMMAND ?? "", ...folders].join("\n");
  if (last?.key !== key || Date.now() - last.atMs > KEEP_MS) {
    const atMs = Date.now();
    const isOver = readCrews(new Set(folders.map(normalizeFsPath))).then(
      (crews) => {
        answer = { key, atMs, crews };
      },
      () => undefined,
    );
    last = { key, atMs, isOver };
  }
  await Promise.race([last.isOver, delay(WAIT_MS, undefined, { ref: false })]);
  const holds = answer?.key === key && Date.now() - answer.atMs < HOLDS_MS;
  return holds ? structuredClone(answer!.crews) : [];
}

/** What the one who has sent a task calls it. Empty when Orca does not say. */
export async function findTaskTitle(id: string): Promise<string> {
  try {
    const args = ["orchestration", "dispatch-show", "--task", id, "--json"];
    const { result } = await runOrcaJson(args, LIMIT_MS);
    const run = textOf(rowOf(result?.dispatch).run_id);
    if (!run) return "";
    const tasks = await ask(["task-list", "--run", run, "--full"], "tasks");
    const task = tasks.find((row) => row.id === id);
    return task ? titleOf(task) : "";
  } catch {
    return "";
  }
}
