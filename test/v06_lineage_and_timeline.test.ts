import { describe, expect, it } from "vitest";
import { reconcileState } from "../src/engine/reconciler.js";
import { hashStatement, validateBlueprint } from "../src/engine/schema.js";

describe("v0.6 development lineage & timeline", () => {
  it("validates optional node.origin and edge.rationale and rejects invalid origin.kind", () => {
    const bp = validateBlueprint({
      version: "1",
      title: "Lineage Test",
      goal: "Test provenance",
      nodes: [
        {
          id: "n1",
          title: "Storage",
          summary: "Persist data",
          origin: {
            kind: "goal",
            reason: "Initial storage milestone",
            createdAt: "2026-12-20T01:00:00.000Z",
            sourceRef: "README.md",
          },
          expectedFiles: ["src/store.mjs"],
        },
        {
          id: "n2",
          title: "Router",
          summary: "Route codes",
          origin: {
            kind: "decision",
            reason: "Derived from JSON storage decision",
          },
          expectedFiles: ["src/router.mjs"],
        },
      ],
      edges: [
        {
          from: "n1",
          to: "n2",
          label: "reads map",
          rationale: "Router requires persisted shortlink lookups",
        },
      ],
    });

    expect(bp.nodes[0]?.origin?.kind).toBe("goal");
    expect(bp.nodes[0]?.origin?.sourceRef).toBe("README.md");
    expect(bp.nodes[1]?.origin?.kind).toBe("decision");
    expect(bp.edges[0]?.rationale).toBe("Router requires persisted shortlink lookups");

    expect(() =>
      validateBlueprint({
        version: "1",
        title: "Bad Origin",
        nodes: [
          {
            id: "n1",
            title: "Bad",
            summary: "Bad origin kind",
            origin: { kind: "magic", reason: "Invalid" },
            expectedFiles: ["a.ts"],
          },
        ],
        edges: [],
      }),
    ).toThrow(/origin\.kind/);
  });

  it("reconciles node origin and chronological timeline events from review, git, and evidence", () => {
    const bp = validateBlueprint({
      version: "1",
      title: "Timeline Test",
      createdAt: "2026-12-20T01:00:00.000Z",
      nodes: [
        {
          id: "n1",
          title: "Core",
          summary: "Core module",
          origin: {
            kind: "goal",
            reason: "Derived from core MVP requirement",
          },
          expectedFiles: ["src/core.mjs"],
          verifyCmd: "node --test",
          assumptions: [
            {
              id: "a1",
              statement: "Persist locally?",
              risk: "high",
              options: ["JSON", "Memory"],
              recommended: "JSON",
            },
          ],
        },
      ],
      edges: [],
    });

    const snapshot = reconcileState({
      blueprint: bp,
      review: {
        blueprintVersion: "1",
        reviewedAt: "2026-12-20T01:05:00.000Z",
        overallStatus: "approved",
        decisions: [
          {
            assumptionId: "a1",
            nodeId: "n1",
            statementHash: hashStatement("Persist locally?"),
            action: "approve",
            selectedOption: "JSON",
            note: "Keep restarts safe",
          },
        ],
        nodeSignoffs: [
          {
            nodeId: "n1",
            action: "accepted",
            note: "Verified atomic write",
            updatedAt: "2026-12-20T01:20:00.000Z",
          },
        ],
      },
      evidence: {
        runs: [
          {
            id: "r1",
            nodeId: "n1",
            cmd: "node --test",
            exitCode: 0,
            durationMs: 120,
            finishedAt: "2026-12-20T01:15:00.000Z",
            outputTail: "ok",
          },
        ],
      },
      git: {
        isGitRepo: true,
        branch: "main",
        headSha: "abc1234",
        baseRef: "0000000",
        baseRefIsLiteralHead: false,
        files: [
          {
            path: "src/core.mjs",
            status: "added",
            additions: 40,
            deletions: 0,
            mtimeMs: Date.parse("2026-12-20T01:10:00.000Z"),
          },
        ],
      },
      findings: [],
    });

    const node = snapshot.nodes[0]!;
    expect(node.origin?.reason).toBe("Derived from core MVP requirement");
    expect(node.timeline?.map((e) => e.kind)).toEqual([
      "origin",
      "decision",
      "code",
      "verify_pass",
      "accepted",
    ]);
    expect(node.timeline?.[1]?.detail).toBe("Keep restarts safe");
    expect(node.timeline?.[3]?.summary).toBe("exit 0 (120ms)");
  });
});
