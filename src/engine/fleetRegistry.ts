import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Attention, AttentionItem } from "./attention.js";
import type { CardsView } from "./cards.js";
import type { Crew } from "./crews.js";
import type { ExampleView } from "./exampleViews.js";
import { withFileLock } from "./fileStore.js";
import type { CheckLine } from "./milestoneChecks.js";
import type { OtherWork } from "./otherWork.js";
import type { FileProblem } from "./planProblem.js";
import { isFinished, isFinishedButFailing } from "./reconciler.js";
import { atomicWriteJson } from "./schema.js";
import { describeStanding, isBrokenNow, type Standing } from "./standing.js";
import { countCrew, nameCrew, nameWork } from "./workName.js";

export interface FleetRegistryEntry {
  workspaceId: string;
  name: string;
  cwd: string;
  port: number;
  /** 0 when another project has got its port since. */
  pid: number;
  startedAt: string;
  /** Where the AI tools that it starts are signed in. Nothing else of the environment. */
  env?: Record<string, string>;
  /** The plan it was opened with, when that was not the usual one. */
  plan?: string;
}

export interface FleetAttentionItem {
  /** Missing for a project that an older version serves. */
  kind?: AttentionItem["kind"];
  /** Only when it is about a milestone. */
  nodeId?: string;
  /** How many more milestones it is about. */
  others?: number;
  /** For a confirmed example that does not do its job. */
  advice?: ExampleView["advice"];
  title: string;
  summary: string;
  /** Accepted work is only listed because it fails now. */
  humanState: string;
  hasImplementation: boolean;
}

/** Something that goes on in a project. */
export interface FleetWork {
  title: string;
  /** The part it belongs to. */
  part?: string;
  at: string;
  /** Somebody is at it right now. Otherwise it is committed and waits to be merged. */
  isRunning: boolean;
}

/** Why nothing is known about a project right now. */
export interface FleetProblem extends Partial<FileProblem> {
  code: "FILE_UNREADABLE" | "NO_ANSWER" | "STATE_FAILED";
}

export interface FleetServerStatus {
  workspaceId: string;
  name: string;
  blueprintTitle: string;
  branch: string;
  cwd: string;
  port: number;
  url: string;
  isCurrent: boolean;
  overallStatus: string;
  /** Without what a project had before its plan. */
  totalNodes: number;
  doneCount: number;
  inProgressCount: number;
  needsDecisionCount: number;
  needsReworkCount: number;
  readyForReviewCount: number;
  /** Finished milestones whose check fails now. */
  failingCount: number;
  scopeDriftCount: number;
  warningsCount: number;
  attentionCount: number;
  terminalWaiterCount: number;
  /** The sentence at the top of its home page. Missing for one that an older version serves. */
  standing?: Standing;
  attentionItems: FleetAttentionItem[];
  /** What somebody is at comes first. */
  inWork: FleetWork[];
  /** One line for each agent that leads others: what it is and how far. Missing when there is none. */
  crews?: string[];
  /** With it, the numbers above are not zero but unknown. */
  problem?: FleetProblem;
  orcaWorktreeId?: string;
  orcaTerminalCount?: number;
  orcaAgents?: string[];
}

/** How long another project may take to work out its state. */
const STATE_LIMIT_MS = 4_000;
const PING_LIMIT_MS = 2_000;

export function computeWorkspaceId(cwd: string): string {
  let normalized: string;
  try {
    normalized = realpathSync(cwd);
  } catch {
    normalized = path.resolve(cwd);
  }
  return createHash("sha256").update(normalized).digest("hex").slice(0, 12);
}

export function getFleetRegistryPath(): string {
  const override = process.env.PLANLENS_REGISTRY_PATH?.trim();
  if (override && override.length > 0) {
    return override;
  }
  return path.join(os.homedir(), ".planlens", "registry.json");
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === "EPERM";
  }
}

function readRawEntries(): FleetRegistryEntry[] {
  const regPath = getFleetRegistryPath();
  if (!existsSync(regPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(regPath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is FleetRegistryEntry =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as FleetRegistryEntry).workspaceId === "string" &&
        typeof (item as FleetRegistryEntry).name === "string" &&
        typeof (item as FleetRegistryEntry).cwd === "string" &&
        typeof (item as FleetRegistryEntry).port === "number" &&
        typeof (item as FleetRegistryEntry).pid === "number" &&
        typeof (item as FleetRegistryEntry).startedAt === "string",
    );
  } catch {
    return [];
  }
}

export function listFleetEntries(): FleetRegistryEntry[] {
  return readRawEntries().filter((entry) => isPidAlive(entry.pid));
}

/** Also those whose service went down with the computer. Who ends one on purpose takes it out. */
export const listKnownProjects = (): FleetRegistryEntry[] =>
  readRawEntries().filter(({ cwd }) => existsSync(cwd));

const AGENT_FOLDERS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];

export const pickAgentFolders = (env: NodeJS.ProcessEnv = process.env): Record<string, string> =>
  Object.fromEntries(AGENT_FOLDERS.flatMap((name) => (env[name] ? [[name, env[name]]] : [])));

type Place = Pick<FleetRegistryEntry, "workspaceId" | "port" | "pid">;

const isSamePlace = (a: Place, b: Place): boolean =>
  a.workspaceId === b.workspaceId && a.port === b.port && a.pid === b.pid;

/** Several services write here. Without the lock the last one wipes out what the others wrote. */
function changeRegistry(change: (known: FleetRegistryEntry[]) => FleetRegistryEntry[]): void {
  const file = getFleetRegistryPath();
  try {
    withFileLock(file, () => {
      const known = readRawEntries().filter(({ pid, cwd }) => isPidAlive(pid) || existsSync(cwd));
      atomicWriteJson(file, change(known));
    });
  } catch {
    // Only the overview is without this project then.
  }
}

export function registerFleetServer(entry: FleetRegistryEntry): void {
  changeRegistry((known) => [
    ...known
      .filter(({ workspaceId }) => workspaceId !== entry.workspaceId)
      // Whoever had the port before has no service any more, whatever runs under its number now.
      .map((other) => (other.port === entry.port ? { ...other, pid: 0 } : other)),
    entry,
  ]);
}

export function unregisterFleetServer(place: Place): void {
  if (!existsSync(getFleetRegistryPath())) return;
  changeRegistry((known) => known.filter((entry) => !isSamePlace(entry, place)));
}

const serverInfoPath = (cwd: string): string => path.join(cwd, ".planlens", "server.json");

function readServerInfo(cwd: string): Place | undefined {
  try {
    const info = JSON.parse(readFileSync(serverInfoPath(cwd), "utf8")) as Partial<Place>;
    const isWhole = Boolean(info.workspaceId && info.port && info.pid && isPidAlive(info.pid));
    return isWhole ? (info as Place) : undefined;
  } catch {
    return undefined;
  }
}

/** Where the service of a project said that it runs. */
function listServicePorts(cwd: string): number[] {
  const id = computeWorkspaceId(cwd);
  const info = readServerInfo(cwd);
  const places: Place[] = [...(info ? [info] : []), ...listFleetEntries()];
  const own = places.filter(({ workspaceId }) => workspaceId === id);
  return [...new Set(own.map(({ port }) => port))];
}

type Reply = { status: number; body: unknown } | "busy" | "none";

function ask(port: number, route: string, limitMs: number): Promise<Reply> {
  return new Promise((resolve) => {
    const headers = { Host: `127.0.0.1:${port}` };
    const options = { hostname: "127.0.0.1", port, path: route, headers, agent: false };
    const req = http.get(options, (res) => {
      let text = "";
      res.setEncoding("utf8").on("data", (part: string) => {
        text += part;
      });
      res.on("error", () => resolve("busy"));
      res.on("end", () => {
        let body: unknown;
        try {
          body = JSON.parse(text);
        } catch {
          // Something else that answers there.
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    const limit = setTimeout(() => {
      resolve("busy");
      req.destroy();
    }, limitMs);
    req.on("close", () => clearTimeout(limit));
    req.on("error", ({ code }: NodeJS.ErrnoException) =>
      // While it ends or is overrun it breaks off; anything else keeps us from asking at all.
      resolve(code === "ECONNRESET" || code === "ETIMEDOUT" ? "busy" : "none"),
    );
  });
}

export type ServiceAnswer = "ours" | "other" | "busy" | "none";

/**
 * Who is at a port. Nobody is only there when the connection is refused: a service that does not
 * answer in time is busy, and a second one next to it would take its place.
 */
export async function askService(
  port: number,
  workspaceId: string,
  limitMs = PING_LIMIT_MS,
): Promise<ServiceAnswer> {
  let reply = await ask(port, "/api/ping", limitMs);
  // One from before that route has to work out everything to say who it is.
  if (typeof reply === "object" && reply.status === 404) {
    reply = await ask(port, "/api/state", Math.max(limitMs, 1_000));
  }
  if (typeof reply === "string") return reply;
  const body = (reply.body ?? {}) as { workspaceId?: string; workspace?: { id?: string } };
  return (body.workspaceId ?? body.workspace?.id) === workspaceId ? "ours" : "other";
}

export interface FoundService {
  port: number;
  answer: ServiceAnswer;
}

export const isLiving = ({ answer }: FoundService): boolean =>
  answer === "ours" || answer === "busy";

/** Who looks after a project, or who is at `port` when the caller names one. */
export async function findService(
  cwd: string,
  { port, limitMs }: { port?: number; limitMs?: number } = {},
): Promise<FoundService> {
  const id = computeWorkspaceId(cwd);
  let found: FoundService = { port: port ?? 0, answer: "none" };
  for (const place of port === undefined ? listServicePorts(cwd) : [port]) {
    found = { port: place, answer: await askService(place, id, limitMs) };
    if (isLiving(found)) break;
  }
  return found;
}

/** `isWanted`: it only ends with the computer or its terminal, and is to come back with them. */
export type Withdraw = (options?: { isWanted?: boolean }) => void;

/**
 * Makes a service the one that hooks and waiting terminals find, unless a living one is that
 * already. Returns how to take it back.
 */
export async function announceService(entry: FleetRegistryEntry): Promise<Withdraw> {
  const holder = await findService(entry.cwd);
  // What is noted for our own port was left behind by whoever had it before.
  if (isLiving(holder) && holder.port !== entry.port) return () => undefined;
  const { workspaceId, port, pid, cwd, startedAt } = entry;
  const file = serverInfoPath(cwd);
  try {
    atomicWriteJson(file, { pid, port, workspaceId, cwd, startedAt });
  } catch {
    // A folder nobody may write to is still in the register.
  }
  registerFleetServer(entry);
  return ({ isWanted = false } = {}) => {
    if (!isWanted) unregisterFleetServer(entry);
    const info = readServerInfo(cwd);
    if (info && isSamePlace(info, entry)) rmSync(file, { force: true });
  };
}

interface ProbedNode {
  id?: string;
  title?: string;
  summary?: string;
  status?: string;
  humanState?: string;
  reworkDetails?: Array<{ kind: string }>;
  checks?: CheckLine;
  matchedFiles?: unknown[];
  latestEvidence?: unknown;
}

interface ProbeStatePayload {
  overallStatus?: string;
  blueprint?: { title?: string };
  git?: { branch?: string; isGitRepo?: boolean };
  codeGap?: object;
  nodes?: ProbedNode[];
  examples?: Array<{ exampleId: string; title: string; isBroken: boolean; isConfirmed: boolean }>;
  /** Older versions do not send these two. */
  attention?: Attention;
  cards?: CardsView;
  otherWork?: OtherWork[];
  crews?: Crew[];
  summary?: {
    pendingAssumptionsCount?: number;
    needsReworkCount?: number;
    readyForReviewCount?: number;
    scopeDriftCount?: number;
    warningsCount?: number;
  };
  live?: { terminalWaiterCount?: number };
  workspace?: { id?: string };
}

const hasImplementation = ({ matchedFiles, latestEvidence }: ProbedNode): boolean =>
  (Array.isArray(matchedFiles) && matchedFiles.length > 0) || Boolean(latestEvidence);

/** The state of a milestone that asks the owner for the same. */
const STATE_OF: Record<AttentionItem["kind"], string> = {
  failing: "human_accepted",
  broken: "human_accepted",
  task: "ready_for_review",
  decide: "needs_decision",
  conflict: "needs_decision",
  lost: "needs_decision",
  review: "ready_for_review",
  example: "ready_for_review",
};

function describeItem(
  item: AttentionItem,
  { nodes = [], examples = [] }: ProbeStatePayload,
): FleetAttentionItem {
  const node = "nodeId" in item ? nodes.find(({ id }) => id === item.nodeId) : undefined;
  const title =
    item.kind === "example"
      ? (examples.find(({ exampleId }) => exampleId === item.exampleId)?.title ?? "")
      : item.title;
  // A project that an older version serves does not send the others.
  const others = "others" in item ? (item.others?.length ?? 0) : 0;
  const isWaiting = item.kind === "broken" && !isBrokenNow(item);
  return {
    kind: item.kind,
    ...("nodeId" in item ? { nodeId: item.nodeId } : {}),
    ...(others > 0 ? { others } : {}),
    ...(item.kind === "broken" ? { advice: item.advice } : {}),
    title,
    summary:
      item.kind === "task"
        ? [item.runner, item.reason].filter(Boolean).join(" · ")
        : (node?.summary ?? ""),
    humanState: isWaiting ? STATE_OF.decide : STATE_OF[item.kind],
    hasImplementation: node !== undefined && hasImplementation(node),
  };
}

/** Older versions also list examples that go on without the owner, several in one item. */
const isForOwner = (item: AttentionItem): boolean =>
  item.kind !== "example" || item.exampleId !== undefined;

/** What waits in a project that an older version serves, as far as its milestones tell. */
const listFromNodes = (nodes: ProbedNode[]): FleetAttentionItem[] =>
  nodes
    .filter(
      (node) =>
        ["needs_rework", "needs_decision", "ready_for_review"].includes(node.humanState ?? "") ||
        isFinishedButFailing(node),
    )
    .map((node) => ({
      nodeId: node.id ?? "",
      title: node.title ?? node.id ?? "",
      summary: node.summary ?? "",
      humanState: node.humanState ?? "waiting",
      hasImplementation: hasImplementation(node),
    }));

const describeInWork = (
  { otherWork = [], nodes = [] }: ProbeStatePayload,
  locale: "zh" | "en",
): FleetWork[] =>
  otherWork.map((item) => {
    const part = nodes.find(({ id }) => id === item.nodeIds[0])?.title;
    return {
      title: nameWork(item, locale),
      ...(part ? { part } : {}),
      at: item.at,
      isRunning: item.isRunning === true || item.openFiles !== undefined,
    };
  });

/** The checks of all its cards decide, as on its home page. */
function standingOf(state: ProbeStatePayload, locale: "zh" | "en"): Standing | undefined {
  const { attention, cards, git: { isGitRepo = true } = {}, codeGap, nodes = [] } = state;
  const { examples } = state;
  if (!attention || !cards) return undefined;
  const { project, areas } = cards;
  const lines = [
    ...nodes.flatMap(({ checks }) => checks ?? []),
    ...(project.examples.length > 0 ? [project.checks] : []),
    ...areas.map(({ checks }) => checks),
  ];
  return describeStanding(attention.now, lines, locale, {
    git: { isGitRepo },
    codeGap,
    examples,
    nodes: nodes.map(({ humanState = "", reworkDetails }) => ({ humanState, reworkDetails })),
  });
}

/** What the overview shows of one project. */
export function describeFleetServer(
  entry: Omit<FleetRegistryEntry, "pid" | "startedAt">,
  state: ProbeStatePayload,
  isCurrent: boolean,
  locale: "zh" | "en" = "zh",
): FleetServerStatus {
  const nodes = state.nodes ?? [];
  const planned = nodes.filter(({ humanState }) => humanState !== "existing");
  const totalNodes = planned.length;
  const doneCount = planned.filter(isFinished).length;
  const inProgressCount = nodes.filter((n) => n.humanState === "in_progress").length;
  const needsDecisionCount = nodes.filter((n) => n.humanState === "needs_decision").length;
  const needsReworkCount =
    state.summary?.needsReworkCount ?? nodes.filter((n) => n.humanState === "needs_rework").length;
  const readyForReviewCount =
    state.summary?.readyForReviewCount ??
    nodes.filter((n) => n.humanState === "ready_for_review").length;
  const failingCount = nodes.filter(isFinishedButFailing).length;
  const scopeDriftCount = state.summary?.scopeDriftCount ?? 0;
  const warningsCount = state.summary?.warningsCount ?? 0;
  const attentionItems =
    state.attention?.now.filter(isForOwner).map((item) => describeItem(item, state)) ??
    listFromNodes(nodes);
  const standing = standingOf(state, locale);

  const crews = (state.crews ?? []).map((crew) => {
    const count = countCrew(crew, locale);
    return `${nameCrew(crew, locale)}${locale === "zh" ? "：" : ": "}${count}`;
  });
  return {
    workspaceId: entry.workspaceId,
    name: entry.name,
    blueprintTitle: state.blueprint?.title?.trim() || entry.name,
    branch: state.git?.branch ?? "",
    cwd: entry.cwd,
    port: entry.port,
    url: `http://127.0.0.1:${entry.port}/`,
    isCurrent,
    overallStatus: state.overallStatus ?? "pending_review",
    totalNodes,
    doneCount,
    inProgressCount,
    needsDecisionCount,
    needsReworkCount,
    readyForReviewCount,
    failingCount,
    scopeDriftCount,
    warningsCount,
    attentionCount: attentionItems.length,
    terminalWaiterCount: state.live?.terminalWaiterCount ?? 0,
    ...(standing ? { standing } : {}),
    attentionItems,
    inWork: describeInWork(state, locale),
    ...(crews.length > 0 ? { crews } : {}),
  };
}

/** A project that cannot be read right now stays in the overview, which says why. */
export const describeSilentServer = (
  entry: Omit<FleetRegistryEntry, "pid" | "startedAt">,
  problem: FleetProblem,
  isCurrent: boolean,
): FleetServerStatus => ({ ...describeFleetServer(entry, {}, isCurrent), problem });

/** What an answer that is no state says about the reason. */
export function toProblem(body: unknown): FleetProblem {
  const { code, file, line, detail, error } = (body ?? {}) as Partial<FleetProblem> & {
    error?: string;
  };
  if (code === "FILE_UNREADABLE") return { code, file, line, detail };
  return { code: "STATE_FAILED", ...(error ? { detail: error } : {}) };
}

/** Undefined when its service is gone, or when another project has the port by now. */
async function askStatus(
  entry: FleetRegistryEntry,
  limitMs: number,
  locale: "zh" | "en",
): Promise<FleetServerStatus | undefined> {
  const reply = await ask(entry.port, "/api/state", limitMs);
  if (reply === "none") return undefined;
  if (reply === "busy") return describeSilentServer(entry, { code: "NO_ANSWER" }, false);
  if (reply.status !== 200) return describeSilentServer(entry, toProblem(reply.body), false);
  const state = reply.body as ProbeStatePayload | undefined;
  const id = state?.workspace?.id;
  if (!state || (id !== undefined && id !== entry.workspaceId)) return undefined;
  return describeFleetServer(entry, state, false, locale);
}

const isUrgent = ({ attentionCount, scopeDriftCount, problem }: FleetServerStatus): boolean =>
  attentionCount > 0 || scopeDriftCount > 0 || problem !== undefined;

/** All running projects, the urgent ones first. `own` is the one that asks. */
export async function queryFleetStatus(
  own: FleetServerStatus,
  locale: "zh" | "en",
  limitMs = STATE_LIMIT_MS,
): Promise<FleetServerStatus[]> {
  const others = listFleetEntries().filter(
    ({ workspaceId, port }) => workspaceId !== own.workspaceId && port !== own.port,
  );
  const asked = await Promise.all(others.map((entry) => askStatus(entry, limitMs, locale)));
  return [own, ...asked.flatMap((status) => status ?? [])].sort(
    (a, b) =>
      Number(isUrgent(b)) - Number(isUrgent(a)) ||
      b.terminalWaiterCount - a.terminalWaiterCount ||
      b.attentionCount - a.attentionCount ||
      a.blueprintTitle.localeCompare(b.blueprintTitle),
  );
}
