import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { atomicWriteJson } from "./schema.js";

export interface FleetRegistryEntry {
  workspaceId: string;
  name: string;
  cwd: string;
  port: number;
  pid: number;
  startedAt: string;
}

export interface FleetAttentionItem {
  nodeId: string;
  title: string;
  summary: string;
  humanState: string;
  hasImplementation: boolean;
  hasTryIt: boolean;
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
  totalNodes: number;
  acceptedCount: number;
  inProgressCount: number;
  needsDecisionCount: number;
  needsReworkCount: number;
  readyForReviewCount: number;
  scopeDriftCount: number;
  warningsCount: number;
  attentionCount: number;
  terminalWaiterCount: number;
  attentionItems: FleetAttentionItem[];
  orcaWorktreeId?: string;
  orcaTerminalCount?: number;
  orcaAgents?: string[];
}

const PROBE_TIMEOUT_MS = 4000;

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

export function registerFleetServer(entry: FleetRegistryEntry): void {
  try {
    const alive = readRawEntries().filter(
      (existing) =>
        isPidAlive(existing.pid) &&
        existing.workspaceId !== entry.workspaceId &&
        existing.port !== entry.port,
    );
    alive.push(entry);
    atomicWriteJson(getFleetRegistryPath(), alive);
  } catch {
    // Non-fatal: fleet registry is best-effort
  }
}

export function unregisterFleetServer(workspaceId: string, pid: number): void {
  try {
    const regPath = getFleetRegistryPath();
    if (!existsSync(regPath)) return;
    const next = readRawEntries().filter(
      (existing) =>
        isPidAlive(existing.pid) && !(existing.workspaceId === workspaceId && existing.pid === pid),
    );
    atomicWriteJson(regPath, next);
  } catch {
    // Non-fatal cleanup
  }
}

interface ProbeStatePayload {
  overallStatus?: string;
  blueprint?: { title?: string };
  git?: { branch?: string };
  nodes?: Array<{
    id?: string;
    title?: string;
    summary?: string;
    humanState?: string;
    matchedFiles?: unknown[];
    latestEvidence?: unknown;
    tryIt?: unknown;
  }>;
  summary?: {
    pendingAssumptionsCount?: number;
    needsReworkCount?: number;
    readyForReviewCount?: number;
    scopeDriftCount?: number;
    warningsCount?: number;
  };
  live?: { terminalWaiterCount?: number };
}

function probeServerState(port: number): Promise<ProbeStatePayload | null> {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/state",
        headers: { Host: `127.0.0.1:${port}` },
        timeout: PROBE_TIMEOUT_MS,
      },
      (res) => {
        if ((res.statusCode ?? 0) !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ProbeStatePayload;
            resolve(parsed);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => {
      resolve(null);
    });
  });
}

function enrichStatus(
  entry: FleetRegistryEntry,
  state: ProbeStatePayload,
  currentWorkspaceId: string,
  currentPort: number,
): FleetServerStatus {
  const nodes = state.nodes ?? [];
  const totalNodes = nodes.length;
  const acceptedCount = nodes.filter((n) => n.humanState === "human_accepted").length;
  const inProgressCount = nodes.filter((n) => n.humanState === "in_progress").length;
  const needsDecisionCount = nodes.filter((n) => n.humanState === "needs_decision").length;
  const needsReworkCount =
    state.summary?.needsReworkCount ?? nodes.filter((n) => n.humanState === "needs_rework").length;
  const readyForReviewCount =
    state.summary?.readyForReviewCount ??
    nodes.filter((n) => n.humanState === "ready_for_review").length;
  const scopeDriftCount = state.summary?.scopeDriftCount ?? 0;
  const warningsCount = state.summary?.warningsCount ?? 0;
  const attentionItems: FleetAttentionItem[] = nodes
    .filter(
      (n) =>
        n.humanState === "needs_rework" ||
        n.humanState === "needs_decision" ||
        n.humanState === "ready_for_review",
    )
    .map((n) => ({
      nodeId: n.id ?? "",
      title: n.title ?? n.id ?? "",
      summary: n.summary ?? "",
      humanState: n.humanState ?? "waiting",
      hasImplementation:
        (Array.isArray(n.matchedFiles) && n.matchedFiles.length > 0) || Boolean(n.latestEvidence),
      hasTryIt: Boolean(n.tryIt),
    }));
  const attentionCount = needsDecisionCount + needsReworkCount + readyForReviewCount;
  const isCurrent = entry.workspaceId === currentWorkspaceId && entry.port === currentPort;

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
    acceptedCount,
    inProgressCount,
    needsDecisionCount,
    needsReworkCount,
    readyForReviewCount,
    scopeDriftCount,
    warningsCount,
    attentionCount,
    terminalWaiterCount: state.live?.terminalWaiterCount ?? 0,
    attentionItems,
  };
}

export async function queryFleetStatus(
  currentWorkspaceId: string,
  currentPort: number,
  currentSnapshot?: ProbeStatePayload,
  currentCwd?: string,
): Promise<FleetServerStatus[]> {
  const entries = listFleetEntries();
  const statuses: FleetServerStatus[] = [];
  let sawCurrent = false;

  const results = await Promise.all(
    entries.map(async (entry) => {
      const isCurrent = entry.workspaceId === currentWorkspaceId && entry.port === currentPort;
      if (isCurrent && currentSnapshot) {
        sawCurrent = true;
        return enrichStatus(entry, currentSnapshot, currentWorkspaceId, currentPort);
      }
      const probed = await probeServerState(entry.port);
      if (!probed) return null;
      if (isCurrent) sawCurrent = true;
      return enrichStatus(entry, probed, currentWorkspaceId, currentPort);
    }),
  );

  for (const r of results) {
    if (r) statuses.push(r);
  }

  if (!sawCurrent && currentSnapshot && currentCwd) {
    statuses.push(
      enrichStatus(
        {
          workspaceId: currentWorkspaceId,
          name: path.basename(currentCwd) || "Project",
          cwd: currentCwd,
          port: currentPort,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        },
        currentSnapshot,
        currentWorkspaceId,
        currentPort,
      ),
    );
  }

  // Sort: highest urgency first (attention > 0, waiter paused, higher attention count, name)
  statuses.sort((a, b) => {
    const aUrgent = a.attentionCount > 0 || a.scopeDriftCount > 0 ? 0 : 1;
    const bUrgent = b.attentionCount > 0 || b.scopeDriftCount > 0 ? 0 : 1;
    if (aUrgent !== bUrgent) return aUrgent - bUrgent;
    if (b.terminalWaiterCount !== a.terminalWaiterCount) {
      return b.terminalWaiterCount - a.terminalWaiterCount;
    }
    if (b.attentionCount !== a.attentionCount) {
      return b.attentionCount - a.attentionCount;
    }
    return a.blueprintTitle.localeCompare(b.blueprintTitle);
  });

  return statuses;
}
