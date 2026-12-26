import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  computeWorkspaceId,
  findService,
  listFleetEntries,
  pickAgentFolders,
  registerFleetServer,
} from "./fleetRegistry.js";
import { getHeadSha } from "./gitInspector.js";
import { ownerEnv } from "./ownerEnv.js";
import { type RunnerModelOption, resolveExecutable } from "./runners.js";
import { atomicWriteJson } from "./schema.js";

const execFileAsync = promisify(execFile);

export interface OrcaRepo {
  id: string;
  displayName: string;
  path: string;
}

export interface OrcaWorktree {
  id: string;
  repoId: string;
  path: string;
  branch: string;
  displayName: string;
  workspaceStatus?: string;
  liveTerminalCount: number;
  liveAgents: string[];
}

export interface OrcaTerminal {
  handle: string;
  worktreeId: string;
  worktreePath: string;
  title: string;
  connected: boolean;
  agentIdentity?: string;
  verdict?: string;
}

export interface OrcaSnapshot {
  available: boolean;
  appVersion?: string;
  repos: OrcaRepo[];
  worktrees: OrcaWorktree[];
  terminals: OrcaTerminal[];
}

interface OrcaCache {
  bin: string;
  atMs: number;
  snapshot: OrcaSnapshot;
}

const CACHE_TTL_MS = 3_000;
const MODELS_CACHE_TTL_MS = 30_000;
let cachedSnapshot: OrcaCache | null = null;
let cachedModels: {
  bin: string;
  atMs: number;
  models: Record<string, RunnerModelOption[]>;
} | null = null;

export function normalizeFsPath(rawPath: string): string {
  try {
    return realpathSync(rawPath);
  } catch {
    return path.resolve(rawPath);
  }
}

export function resolveOrcaBinary(): string | undefined {
  const override = process.env.ORCA_CLI_COMMAND?.trim();
  if (override && override.length > 0) {
    return resolveExecutable(override);
  }
  if (process.platform === "linux") {
    // On Linux never invoke bare `orca` (GNOME screen reader)
    return resolveExecutable("orca-ide");
  }
  return resolveExecutable("orca");
}

function stripBranchRef(branch: string | undefined): string {
  if (!branch) return "";
  return branch.replace(/^refs\/heads\//, "");
}

export async function runOrcaJson(
  args: string[],
  timeoutMs = 5_000,
): Promise<{
  ok: boolean;
  result?: Record<string, unknown>;
  rawResult?: unknown;
  error?: string;
  raw: string;
}> {
  const bin = resolveOrcaBinary();
  if (!bin) {
    return { ok: false, error: "Orca CLI not found", raw: "" };
  }
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: ownerEnv(),
    });
    const raw = (stdout || stderr || "").trim();
    if (!raw) {
      return { ok: false, error: "Empty Orca response", raw: "" };
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed.ok === false) {
      const errObj = parsed.error as Record<string, unknown> | string | undefined;
      const errMsg =
        typeof errObj === "string"
          ? errObj
          : typeof errObj?.message === "string"
            ? errObj.message
            : "Orca command returned ok: false";
      return { ok: false, error: errMsg, raw };
    }
    const rawResult = "result" in parsed ? parsed.result : parsed;
    const result =
      typeof parsed.result === "object" && parsed.result !== null && !Array.isArray(parsed.result)
        ? (parsed.result as Record<string, unknown>)
        : Array.isArray(parsed.result)
          ? undefined
          : parsed;
    return { ok: true, result, rawResult, raw };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: msg, raw: msg };
  }
}

export async function getOrcaSnapshot(opts?: { bypassCache?: boolean }): Promise<OrcaSnapshot> {
  const bin = resolveOrcaBinary();
  if (!bin) {
    return { available: false, repos: [], worktrees: [], terminals: [] };
  }

  const now = Date.now();
  if (
    !opts?.bypassCache &&
    cachedSnapshot &&
    cachedSnapshot.bin === bin &&
    now - cachedSnapshot.atMs < CACHE_TTL_MS
  ) {
    return cachedSnapshot.snapshot;
  }

  const statusRes = await runOrcaJson(["status", "--json"], 3_000);
  if (!statusRes.ok) {
    const unavailable: OrcaSnapshot = {
      available: false,
      repos: [],
      worktrees: [],
      terminals: [],
    };
    cachedSnapshot = { bin, atMs: now, snapshot: unavailable };
    return unavailable;
  }

  const runtime = statusRes.result?.runtime as Record<string, unknown> | undefined;
  const appVersion = typeof runtime?.appVersion === "string" ? runtime.appVersion : undefined;

  const [repoRes, wtRes, termRes] = await Promise.all([
    runOrcaJson(["repo", "list", "--json"], 5_000),
    runOrcaJson(["worktree", "list", "--limit", "100", "--json"], 5_000),
    runOrcaJson(["terminal", "list", "--json"], 5_000),
  ]);

  const rawRepos = Array.isArray(repoRes.result?.repos)
    ? (repoRes.result.repos as Array<Record<string, unknown>>)
    : [];
  const repos: OrcaRepo[] = rawRepos
    .filter(
      (r) => typeof r.id === "string" && typeof r.path === "string" && r.path.trim().length > 0,
    )
    .map((r) => ({
      id: r.id as string,
      displayName:
        typeof r.displayName === "string" && r.displayName.trim().length > 0
          ? r.displayName.trim()
          : path.basename(r.path as string),
      path: r.path as string,
    }));

  const rawTerms = Array.isArray(termRes.result?.terminals)
    ? (termRes.result.terminals as Array<Record<string, unknown>>)
    : [];
  const terminals: OrcaTerminal[] = rawTerms
    .filter((t) => typeof t.handle === "string")
    .map((t) => ({
      handle: t.handle as string,
      worktreeId: typeof t.worktreeId === "string" ? t.worktreeId : "",
      worktreePath: typeof t.worktreePath === "string" ? t.worktreePath : "",
      title: typeof t.title === "string" ? t.title : "",
      connected: Boolean(t.connected),
      ...(typeof t.agentIdentity === "string" && t.agentIdentity.length > 0
        ? { agentIdentity: t.agentIdentity }
        : {}),
      ...(typeof t.verdict === "string" && t.verdict.length > 0 ? { verdict: t.verdict } : {}),
    }));

  const termByNormPath = new Map<string, { count: number; agents: Set<string> }>();
  for (const term of terminals) {
    if (!term.worktreePath) continue;
    const norm = normalizeFsPath(term.worktreePath);
    let bucket = termByNormPath.get(norm);
    if (!bucket) {
      bucket = { count: 0, agents: new Set<string>() };
      termByNormPath.set(norm, bucket);
    }
    bucket.count += 1;
    if (term.agentIdentity) {
      bucket.agents.add(term.agentIdentity);
    }
  }

  const rawWorktrees = Array.isArray(wtRes.result?.worktrees)
    ? (wtRes.result.worktrees as Array<Record<string, unknown>>)
    : [];
  const worktrees: OrcaWorktree[] = rawWorktrees
    .filter(
      (w) =>
        w.isArchived !== true &&
        typeof w.id === "string" &&
        typeof w.path === "string" &&
        w.path.trim().length > 0,
    )
    .map((w) => {
      const wtPath = w.path as string;
      const norm = normalizeFsPath(wtPath);
      const bucket = termByNormPath.get(norm);
      return {
        id: w.id as string,
        repoId: typeof w.repoId === "string" ? w.repoId : "",
        path: wtPath,
        branch: stripBranchRef(typeof w.branch === "string" ? w.branch : undefined),
        displayName:
          typeof w.displayName === "string" && w.displayName.trim().length > 0
            ? w.displayName.trim()
            : path.basename(wtPath),
        ...(typeof w.workspaceStatus === "string" ? { workspaceStatus: w.workspaceStatus } : {}),
        liveTerminalCount: bucket?.count ?? 0,
        liveAgents: bucket ? Array.from(bucket.agents) : [],
      };
    });

  const snapshot: OrcaSnapshot = {
    available: true,
    ...(appVersion ? { appVersion } : {}),
    repos,
    worktrees,
    terminals,
  };
  cachedSnapshot = { bin, atMs: now, snapshot };
  return snapshot;
}

export async function getOrcaAgentModels(opts?: {
  bypassCache?: boolean;
}): Promise<Record<string, RunnerModelOption[]>> {
  const bin = resolveOrcaBinary();
  if (!bin) return {};

  const now = Date.now();
  if (
    !opts?.bypassCache &&
    cachedModels &&
    cachedModels.bin === bin &&
    now - cachedModels.atMs < MODELS_CACHE_TTL_MS
  ) {
    return cachedModels.models;
  }

  const res = await runOrcaJson(["agent", "models", "--json"], 4_000);
  if (!res.ok) {
    cachedModels = { bin, atMs: now, models: {} };
    return {};
  }

  const entries = Array.isArray(res.rawResult) ? res.rawResult : [];
  const byAgent: Record<string, RunnerModelOption[]> = {};
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const agent = typeof rec.agent === "string" ? rec.agent.trim() : "";
    if (!agent || !Array.isArray(rec.models)) continue;
    const parsedModels: RunnerModelOption[] = [];
    const seen = new Set<string>();
    for (const m of rec.models) {
      if (typeof m !== "object" || m === null) continue;
      const mr = m as Record<string, unknown>;
      const id = typeof mr.id === "string" ? mr.id.trim() : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const label =
        typeof mr.label === "string" && mr.label.trim().length > 0 ? mr.label.trim() : id;
      parsedModels.push({
        id,
        label,
        ...(typeof mr.description === "string" && mr.description.trim().length > 0
          ? { description: mr.description.trim() }
          : {}),
        ...(mr.isDefault === true ? { isDefault: true } : {}),
      });
    }
    byAgent[agent] = parsedModels;
  }

  cachedModels = { bin, atMs: now, models: byAgent };
  return byAgent;
}

export async function createOrcaWorktree(params: {
  repoId: string;
  name: string;
  baseBranch?: string;
  agent?: string;
  model?: string;
  prompt?: string;
}): Promise<{
  ok: boolean;
  path?: string;
  worktreeId?: string;
  branch?: string;
  error?: string;
}> {
  const args = [
    "worktree",
    "create",
    "--repo",
    `id:${params.repoId}`,
    "--name",
    params.name,
    "--no-parent",
    "--json",
  ];
  if (params.baseBranch?.trim()) {
    args.push("--base-branch", params.baseBranch.trim());
  }
  if (params.agent?.trim()) {
    args.push("--agent", params.agent.trim());
    if (params.model?.trim()) {
      args.push("--model", params.model.trim());
    }
  }
  if (params.prompt?.trim()) {
    args.push("--prompt", params.prompt.trim());
  }
  const res = await runOrcaJson(args, 20_000);
  if (!res.ok) {
    return { ok: false, error: res.error ?? "Failed to create Orca worktree" };
  }
  const wt =
    typeof res.result?.worktree === "object" && res.result.worktree !== null
      ? (res.result.worktree as Record<string, unknown>)
      : res.result;
  const createdPath = typeof wt?.path === "string" ? wt.path : undefined;
  const worktreeId = typeof wt?.id === "string" ? wt.id : undefined;
  const branch = stripBranchRef(typeof wt?.branch === "string" ? wt.branch : undefined);
  if (!createdPath) {
    return {
      ok: false,
      error: "Orca did not return created worktree path",
    };
  }
  cachedSnapshot = null;
  return { ok: true, path: createdPath, worktreeId, branch };
}

export async function launchOrcaAgent(params: {
  cwd: string;
  agent: string;
  prompt: string;
  model?: string;
  focus?: boolean;
}): Promise<{
  ok: boolean;
  handle?: string;
  detail?: string;
  outputTail: string;
}> {
  const args = [
    "agent",
    "launch",
    "--agent",
    params.agent,
    "--worktree",
    `path:${params.cwd}`,
    "--prompt",
    params.prompt,
    "--json",
  ];
  if (params.model?.trim()) {
    args.push("--model", params.model.trim());
  }
  if (params.focus) {
    args.push("--focus");
  }
  const res = await runOrcaJson(args, 15_000);
  if (!res.ok) {
    return {
      ok: false,
      detail: res.error,
      outputTail: res.error ?? "Orca agent launch failed",
    };
  }
  const launch =
    typeof res.result?.launch === "object" && res.result.launch !== null
      ? (res.result.launch as Record<string, unknown>)
      : undefined;
  const outcome =
    typeof launch?.outcome === "object" && launch.outcome !== null
      ? (launch.outcome as Record<string, unknown>)
      : undefined;
  const handle =
    typeof outcome?.handle === "string"
      ? outcome.handle
      : typeof res.result?.agentTerminalHandle === "string"
        ? res.result.agentTerminalHandle
        : undefined;
  const receipt =
    typeof launch?.receipt === "object" && launch.receipt !== null
      ? (launch.receipt as Record<string, unknown>)
      : undefined;
  const detail =
    typeof receipt?.detail === "string"
      ? receipt.detail
      : handle
        ? `Launched in Orca (${handle})`
        : "Launched in Orca";
  cachedSnapshot = null;
  return {
    ok: true,
    handle,
    detail,
    outputTail: detail,
  };
}

export async function activateOrcaWorktree(cwd: string): Promise<{
  ok: boolean;
  detail?: string;
}> {
  const res = await runOrcaJson(
    ["worktree", "activate", "--worktree", `path:${cwd}`, "--json"],
    8_000,
  );
  if (!res.ok) {
    return { ok: false, detail: res.error };
  }
  return { ok: true, detail: `Activated ${path.basename(cwd)} in Orca` };
}

export async function closeOrcaTerminal(handle: string): Promise<{
  ok: boolean;
  alreadyClosed?: boolean;
  detail?: string;
}> {
  const cleanHandle = handle.trim();
  if (!cleanHandle || cleanHandle.startsWith("-")) {
    return { ok: false, detail: "Invalid Orca terminal handle" };
  }
  const res = await runOrcaJson(
    ["terminal", "close", "--terminal", cleanHandle, "--tab", "--json"],
    8_000,
  );
  cachedSnapshot = null;
  if (res.ok) {
    return { ok: true, detail: "Closed Orca terminal" };
  }
  const errText = res.error ?? "Failed to close Orca terminal";
  if (/not found|unknown terminal|already closed|no such terminal/i.test(errText)) {
    return { ok: true, alreadyClosed: true, detail: errText };
  }
  return { ok: false, detail: errText };
}

export async function ensureStarterBlueprint(params: {
  targetDir: string;
  title?: string;
  goal?: string;
}): Promise<void> {
  const bpPath = path.join(params.targetDir, ".planlens", "blueprint.json");
  if (existsSync(bpPath)) return;
  if (!params.title && !params.goal) return;

  mkdirSync(path.join(params.targetDir, ".planlens"), { recursive: true });
  let baseRef = "HEAD";
  try {
    const sha = await getHeadSha(params.targetDir);
    if (sha) baseRef = sha;
  } catch {
    // non-git or empty repo fallback
  }
  atomicWriteJson(bpPath, {
    version: "1",
    title: params.title?.trim() || path.basename(params.targetDir),
    ...(params.goal?.trim() ? { goal: params.goal.trim() } : {}),
    baseRef,
    createdAt: new Date().toISOString(),
    source: "blueprint-json",
    nodes: [],
    edges: [],
  });
}

/** A project has a service, but that does not answer; a second one would take its place. */
export class ServiceBusyError extends Error {}

export async function spawnPlanlensWorker(params: {
  targetDir: string;
  title?: string;
  goal?: string;
  cliEntryPath?: string;
  /** Any free one without it. */
  port?: number;
  /** Where the AI tools are signed in, for what is not set here. Anything else is left out. */
  env?: Record<string, string>;
  plan?: string;
  waitMs?: number;
}): Promise<{
  workspaceId: string;
  port: number;
  url: string;
  pid?: number;
  alreadyRunning: boolean;
}> {
  const normalizedTarget = normalizeFsPath(params.targetDir);

  const living = await findService(normalizedTarget);
  if (living.answer === "busy") {
    throw new ServiceBusyError(`The service of ${normalizedTarget} is busy`);
  }
  if (living.answer === "ours") {
    const { port } = living;
    return {
      workspaceId: computeWorkspaceId(normalizedTarget),
      port,
      url: `http://127.0.0.1:${port}/`,
      alreadyRunning: true,
    };
  }

  await ensureStarterBlueprint({
    targetDir: normalizedTarget,
    title: params.title,
    goal: params.goal,
  });

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const distCandidate = path.resolve(moduleDir, "..", "cli.js");
  const fallbackDistCandidate = path.resolve(moduleDir, "..", "..", "dist", "cli.js");
  const cliEntryPath =
    params.cliEntryPath ?? (existsSync(distCandidate) ? distCandidate : fallbackDistCandidate);

  // Spawn fully detached with stdio: "ignore" so there are no parent pipes
  // to break and trigger EPIPE crashes on subsequent activity console logs.
  const { port = 0, env, plan, waitMs = 8_000 } = params;
  const args = [cliEntryPath, "open", "--no-open", "--port", String(port)];
  if (plan) args.push(`--plan=${plan}`);
  const child = spawn(process.execPath, args, {
    cwd: normalizedTarget,
    detached: true,
    stdio: "ignore",
    env: { ...ownerEnv(), ...pickAgentFolders(env), ...pickAgentFolders() },
  });

  let earlyError: Error | null = null;
  const onError = (err: Error) => {
    earlyError = err;
  };
  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (!earlyError) {
      earlyError = new Error(
        `planlens worker exited early (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
    }
  };
  child.once("error", onError);
  child.once("exit", onExit);

  const serverInfoPath = path.join(normalizedTarget, ".planlens", "server.json");
  const deadline = Date.now() + waitMs;
  let started: { workspaceId: string; port: number } | undefined;

  try {
    while (Date.now() < deadline) {
      const matched = listFleetEntries().find((entry) => entry.pid === child.pid);
      if (matched) {
        started = { workspaceId: matched.workspaceId, port: matched.port };
        break;
      }
      if (earlyError) {
        throw earlyError;
      }

      if (typeof child.pid === "number" && existsSync(serverInfoPath)) {
        try {
          const info = JSON.parse(readFileSync(serverInfoPath, "utf8")) as {
            pid?: unknown;
            port?: unknown;
            workspaceId?: unknown;
          };
          if (
            info.pid === child.pid &&
            typeof info.port === "number" &&
            info.port > 0 &&
            typeof info.workspaceId === "string" &&
            info.workspaceId.length > 0
          ) {
            registerFleetServer({
              workspaceId: info.workspaceId,
              name: path.basename(normalizedTarget),
              cwd: normalizedTarget,
              port: info.port,
              pid: child.pid,
              startedAt: new Date().toISOString(),
            });
            started = { workspaceId: info.workspaceId, port: info.port };
            break;
          }
        } catch {
          // Partial write or transient parse error; keep polling
        }
      }

      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    if (!started) {
      throw new Error(`Timed out waiting for planlens worker in ${normalizedTarget} to register`);
    }
  } finally {
    child.removeListener("error", onError);
    child.removeListener("exit", onExit);
  }

  child.removeAllListeners();
  child.unref();

  return {
    workspaceId: started.workspaceId,
    port: started.port,
    url: `http://127.0.0.1:${started.port}/`,
    ...(typeof child.pid === "number" ? { pid: child.pid } : {}),
    alreadyRunning: false,
  };
}

export async function bootstrapLocalGitFolder(params: {
  targetDir: string;
  title: string;
  goal?: string;
}): Promise<void> {
  mkdirSync(params.targetDir, { recursive: true });
  const readmeLines = [
    `# ${params.title}`,
    "",
    params.goal?.trim() || "Started with PlanLens.",
    "",
  ];
  writeFileSync(path.join(params.targetDir, "README.md"), readmeLines.join("\n"), "utf8");
  try {
    await execFileAsync("git", ["init", "-b", "main"], {
      cwd: params.targetDir,
    });
    await execFileAsync("git", ["add", "README.md"], { cwd: params.targetDir });
    await execFileAsync(
      "git",
      [
        "-c",
        "user.name=PlanLens",
        "-c",
        "user.email=planlens@local",
        "commit",
        "-q",
        "-m",
        `feat: bootstrap ${params.title}`,
      ],
      { cwd: params.targetDir },
    );
  } catch {
    // Non-fatal if git is unavailable or pre-commit hook rejects
  }
}
