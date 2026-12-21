import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  atomicWriteJson,
  type Blueprint,
  type EvidenceFile,
  type EvidenceRun,
  validateEvidence,
} from "./schema.js";

const MAX_OUTPUT_TAIL = 4096;

function capOutputTail(text: string): string {
  let tail = text.length > MAX_OUTPUT_TAIL ? text.slice(text.length - MAX_OUTPUT_TAIL) : text;
  while (Buffer.byteLength(tail, "utf8") > MAX_OUTPUT_TAIL) {
    tail = tail.slice(1);
  }
  return tail;
}

export function resolveTargetNodeIds(
  blueprint: Blueprint,
  cmd: string,
  nodeId?: string,
  allChangedNodeIds?: string[],
): Array<string | null> {
  if (nodeId !== undefined && nodeId.trim().length > 0) {
    return [nodeId.trim()];
  }

  if (allChangedNodeIds !== undefined && allChangedNodeIds.length > 0) {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const id of allChangedNodeIds) {
      if (!seen.has(id)) {
        seen.add(id);
        deduped.push(id);
      }
    }
    return deduped;
  }

  const trimmedCmd = cmd.trim();
  if (trimmedCmd.length === 0) {
    return [null];
  }
  const matched = blueprint.nodes
    .filter((node) => node.verifyCmd !== undefined && node.verifyCmd.trim() === trimmedCmd)
    .map((node) => node.id);

  if (matched.length > 0) {
    return matched;
  }

  return [null];
}

function executeCommand(
  cwd: string,
  cmd: string,
  onChunk?: (chunk: string) => void,
): Promise<{ exitCode: number; durationMs: number; outputTail: string }> {
  return new Promise((resolve) => {
    const startMs = Date.now();
    let buffer = "";
    let settled = false;

    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      const durationMs = Math.max(0, Date.now() - startMs);
      resolve({
        exitCode,
        durationMs,
        outputTail: capOutputTail(buffer),
      });
    };

    const appendChunk = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      buffer += text;
      if (buffer.length > MAX_OUTPUT_TAIL * 2) {
        buffer = buffer.slice(buffer.length - MAX_OUTPUT_TAIL * 2);
      }
      if (onChunk && text.length > 0) {
        try {
          onChunk(text);
        } catch {
          // Do not let streaming observer errors disrupt command execution
        }
      }
    };

    const child = spawn(cmd, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);

    child.on("error", (err) => {
      appendChunk(`\n${err.message}`);
      finish(1);
    });

    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

function readExistingEvidence(evidencePath: string): EvidenceFile {
  if (!existsSync(evidencePath)) {
    return { runs: [] };
  }
  const raw = readFileSync(evidencePath, "utf8");
  return validateEvidence(JSON.parse(raw));
}

export async function runVerification(params: {
  cwd: string;
  cmd: string;
  nodeIds: Array<string | null>;
  evidencePath: string;
  gitHead?: string;
  onChunk?: (chunk: string) => void;
}): Promise<EvidenceRun[]> {
  const { cwd, cmd, nodeIds, evidencePath, gitHead, onChunk } = params;
  const targets = nodeIds.length > 0 ? nodeIds : [null];

  const result = await executeCommand(cwd, cmd, onChunk);
  const finishedAt = new Date().toISOString();
  const baseId = `${Date.now()}-${randomBytes(4).toString("hex")}`;

  const newRuns: EvidenceRun[] = targets.map((targetNodeId, idx) => {
    const run: EvidenceRun = {
      id: targets.length === 1 ? baseId : `${baseId}-${idx}`,
      cmd,
      exitCode: result.exitCode,
      durationMs: result.durationMs,
      finishedAt,
      outputTail: result.outputTail,
    };
    if (targetNodeId !== null && targetNodeId !== undefined) {
      run.nodeId = targetNodeId;
    }
    if (gitHead !== undefined && gitHead.length > 0) {
      run.gitHead = gitHead;
    }
    return run;
  });

  const existing = readExistingEvidence(evidencePath);
  const updated: EvidenceFile = {
    runs: [...existing.runs, ...newRuns],
  };
  atomicWriteJson(evidencePath, updated);

  return newRuns;
}
