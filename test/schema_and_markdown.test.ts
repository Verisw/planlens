import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseMarkdownPlan } from "../src/engine/markdownFallback.js";
import {
  atomicWriteJson,
  type Blueprint,
  computeOverallReviewStatus,
  hashStatement,
  type ReviewFile,
  reconcileReviewDecisions,
  validateBlueprint,
  validateEvidence,
  validateReview,
} from "../src/engine/schema.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "planlens-schema-test-"));
  tempDirs.push(dir);
  return dir;
}

describe("schema validation", () => {
  it("validateBlueprint rejects missing node id or duplicate node ids", () => {
    expect(() =>
      validateBlueprint({
        version: "1",
        title: "Missing ID",
        nodes: [{ title: "Node", summary: "s", expectedFiles: [] }],
        edges: [],
      }),
    ).toThrow(/node.*id/i);

    expect(() =>
      validateBlueprint({
        version: "1",
        title: "Duplicate IDs",
        nodes: [
          { id: "dup", title: "One", summary: "first", expectedFiles: ["src/a.ts"] },
          { id: "dup", title: "Two", summary: "second", expectedFiles: ["src/b.ts"] },
        ],
        edges: [],
      }),
    ).toThrow(/duplicate.*id/i);
  });

  it("validateBlueprint accepts a valid blueprint and rejects unknown edge references", () => {
    const valid = validateBlueprint({
      version: "1",
      title: "Payment Retry",
      goal: "Handle transient errors",
      baseRef: "0a56642",
      source: "blueprint-json",
      nodes: [
        {
          id: "schema",
          title: "DB Migration",
          summary: "Add retry_count column",
          expectedFiles: ["src/db/schema.ts"],
        },
        {
          id: "retry",
          title: "Retry Worker",
          summary: "Retry failed payments",
          concreteExample: {
            input: "Stripe 502 on attempt 1",
            output: "Retries with same idempotencyKey and succeeds",
          },
          expectedFiles: ["src/retry.ts"],
          verifyCmd: "npm test -- retry",
          assumptions: [
            {
              id: "a-1",
              statement: "Retry up to 3 times",
              risk: "medium",
              options: ["3 times", "5 times"],
              recommended: "3 times",
            },
          ],
        },
      ],
      edges: [{ from: "schema", to: "retry", label: "retry_count col" }],
    });

    expect(valid.nodes).toHaveLength(2);
    expect(valid.edges[0]?.label).toBe("retry_count col");

    expect(() =>
      validateBlueprint({
        version: "1",
        title: "Bad Edge",
        nodes: [{ id: "only", title: "Only", summary: "s", expectedFiles: [] }],
        edges: [{ from: "only", to: "ghost" }],
      }),
    ).toThrow(/ghost/i);
  });

  it("validateReview and validateEvidence validate valid and invalid payloads", () => {
    const review = validateReview({
      blueprintVersion: "1",
      reviewedAt: "2026-12-19T20:10:00Z",
      overallStatus: "changes_requested",
      decisions: [
        {
          assumptionId: "a-1",
          nodeId: "retry",
          statementHash: hashStatement("Retry up to 3 times"),
          action: "override",
          selectedOption: "5 times",
          note: "Keep max wait under 2m",
        },
      ],
      generalNotes: "No dependency bumps",
    });
    expect(review.overallStatus).toBe("changes_requested");

    expect(() =>
      validateReview({
        blueprintVersion: "1",
        reviewedAt: "2026-12-19T20:10:00Z",
        overallStatus: "bad_status",
        decisions: [],
      }),
    ).toThrow(/overallStatus/i);

    const evidence = validateEvidence({
      runs: [
        {
          id: "run-1",
          nodeId: "retry",
          cmd: "npm test",
          exitCode: 0,
          durationMs: 120,
          finishedAt: "2026-12-19T20:15:00.000Z",
          gitHead: "0a56642",
          outputTail: "ok",
        },
      ],
    });
    expect(evidence.runs).toHaveLength(1);

    expect(() =>
      validateEvidence({
        runs: [{ id: "run-1", cmd: "npm test", exitCode: "0" }],
      }),
    ).toThrow(/exitCode/i);
  });
});

describe("hashStatement and review reconciliation", () => {
  it("hashStatement normalizes whitespace and casing to 8 hex chars", () => {
    const h1 = hashStatement("Retry   up to\n3 Times");
    const h2 = hashStatement("retry up to 3 times");
    expect(h1).toMatch(/^[0-9a-f]{8}$/);
    expect(h1).toBe(h2);
  });

  it("reconcileReviewDecisions preserves matching assumptionId+statementHash, resets edited assumption, and derives overallStatus", () => {
    const unchangedStmt = "Use exponential backoff with jitter";
    const editedOldStmt = "Retry up to 3 times";
    const editedNewStmt = "Retry up to 5 times with circuit breaker";

    const blueprint: Blueprint = {
      version: "2",
      title: "Retry v2",
      nodes: [
        {
          id: "retry",
          title: "Retry Handler",
          summary: "Handles retries",
          expectedFiles: ["src/retry.ts"],
          assumptions: [
            { id: "a-keep", statement: unchangedStmt, risk: "low" },
            { id: "a-edited", statement: editedNewStmt, risk: "high" },
          ],
        },
      ],
      edges: [],
    };

    const prior: ReviewFile = {
      blueprintVersion: "1",
      reviewedAt: "2026-12-19T20:00:00Z",
      overallStatus: "approved",
      decisions: [
        {
          assumptionId: "a-keep",
          nodeId: "retry",
          statementHash: hashStatement(unchangedStmt),
          action: "approve",
        },
        {
          assumptionId: "a-edited",
          nodeId: "retry",
          statementHash: hashStatement(editedOldStmt),
          action: "approve",
        },
      ],
    };

    const reconciled = reconcileReviewDecisions(blueprint, prior);
    expect(reconciled.decisions).toHaveLength(1);
    expect(reconciled.decisions[0]?.assumptionId).toBe("a-keep");
    expect(reconciled.staleCount).toBe(1);
    expect(reconciled.overallStatus).toBe("pending_review");

    // Answering the edited assumption with approve makes overallStatus approved
    const approvedDecisions = [
      ...reconciled.decisions,
      {
        assumptionId: "a-edited",
        nodeId: "retry",
        statementHash: hashStatement(editedNewStmt),
        action: "approve" as const,
      },
    ];
    expect(computeOverallReviewStatus(blueprint, approvedDecisions)).toBe("approved");

    // Any override or reject yields changes_requested
    const overrideDecisions = [
      reconciled.decisions[0]!,
      {
        assumptionId: "a-edited",
        nodeId: "retry",
        statementHash: hashStatement(editedNewStmt),
        action: "override" as const,
        selectedOption: "3 times",
      },
    ];
    expect(computeOverallReviewStatus(blueprint, overrideDecisions)).toBe("changes_requested");

    // When a prior override's statement changes, it resets to pending_review (not changes_requested)
    const priorWithEditedOverride: ReviewFile = {
      ...prior,
      overallStatus: "changes_requested",
      decisions: [
        {
          assumptionId: "a-keep",
          nodeId: "retry",
          statementHash: hashStatement(unchangedStmt),
          action: "approve",
        },
        {
          assumptionId: "a-edited",
          nodeId: "retry",
          statementHash: hashStatement(editedOldStmt),
          action: "reject",
        },
      ],
    };
    const reconciledOverride = reconcileReviewDecisions(blueprint, priorWithEditedOverride);
    expect(reconciledOverride.decisions).toHaveLength(1);
    expect(reconciledOverride.staleCount).toBe(1);
    expect(reconciledOverride.overallStatus).toBe("pending_review");

    // Calling computeOverallReviewStatus directly with a stale/orphaned override/reject
    // must ignore unmatched decisions and return pending_review (or approved if all current match).
    expect(computeOverallReviewStatus(blueprint, priorWithEditedOverride.decisions)).toBe(
      "pending_review",
    );
    expect(
      computeOverallReviewStatus(blueprint, [
        {
          assumptionId: "a-keep",
          nodeId: "retry",
          statementHash: hashStatement(unchangedStmt),
          action: "approve",
        },
        {
          assumptionId: "a-edited",
          nodeId: "retry",
          statementHash: hashStatement(editedNewStmt),
          action: "approve",
        },
        {
          assumptionId: "a-removed",
          nodeId: "retry",
          statementHash: hashStatement("removed assumption"),
          action: "override",
          selectedOption: "old option",
        },
      ]),
    ).toBe("approved");
  });

  it("reconcileReviewDecisions handles null prior review", () => {
    const blueprint: Blueprint = {
      version: "1",
      title: "Fresh",
      nodes: [
        {
          id: "n1",
          title: "Node 1",
          summary: "First",
          expectedFiles: [],
          assumptions: [{ id: "a1", statement: "Default timeout 5s", risk: "low" }],
        },
      ],
      edges: [],
    };
    const res = reconcileReviewDecisions(blueprint, null);
    expect(res.decisions).toEqual([]);
    expect(res.staleCount).toBe(0);
    expect(res.overallStatus).toBe("pending_review");
  });
});

describe("atomicWriteJson", () => {
  it("atomicWriteJson persists valid JSON without leaving temp files behind", () => {
    const dir = makeTempDir();
    const target = path.join(dir, ".planlens", "review.json");
    const payload = { hello: "world", count: 3, nested: { ok: true } };

    atomicWriteJson(target, payload);

    const parsed = JSON.parse(readFileSync(target, "utf8"));
    expect(parsed).toEqual(payload);
    expect(readdirSync(path.dirname(target))).toEqual(["review.json"]);
  });
});

describe("parseMarkdownPlan", () => {
  it("parseMarkdownPlan extracts headings, inline file paths, checklist items, and sequential edges", () => {
    const md = `# Checkout Retry Plan

## Step 1: Schema Setup
- Add retry count column in \`src/db/schema.ts\`
- Update migration \`migrations/001_retry.sql\`
- [ ] Which name should the column have? (retries | attempts)

### Step 2: Retry Worker
- Implement backoff in \`src/payments/retry.ts\`
- Add tests in \`test/retry.test.ts\`
- Run \`npm test\` before finishing
- [ ] Max 3 retry attempts
- [x] Reuse idempotency key

## Step 3: Alerts
- Emit webhook event from \`src/alerts/webhook.ts\`
`;

    const bp = parseMarkdownPlan(md, { baseRef: "abc1234" });

    expect(bp.source).toBe("markdown-fallback");
    expect(bp.title).toBe("Checkout Retry Plan");
    expect(bp.baseRef).toBe("abc1234");
    expect(bp.nodes).toHaveLength(3);

    const [n1, n2, n3] = bp.nodes;
    expect(n1?.title).toBe("Step 1: Schema Setup");
    expect(n1?.expectedFiles).toEqual(["src/db/schema.ts", "migrations/001_retry.sql"]);
    expect(n1?.assumptions).toMatchObject([
      { statement: "Which name should the column have?", options: ["retries", "attempts"] },
    ]);
    expect(n1?.summary).toContain("Add retry count column");

    expect(n2?.title).toBe("Step 2: Retry Worker");
    expect(n2?.expectedFiles).toEqual(["src/payments/retry.ts", "test/retry.test.ts"]);
    // A box that offers nothing to choose from is a step, ticked or not.
    expect(n2?.assumptions).toBeUndefined();

    expect(n3?.title).toBe("Step 3: Alerts");
    expect(n3?.expectedFiles).toEqual(["src/alerts/webhook.ts"]);

    expect(bp.edges).toEqual([
      { from: n1!.id, to: n2!.id },
      { from: n2!.id, to: n3!.id },
    ]);

    // Output itself must pass validateBlueprint
    expect(() => validateBlueprint(bp)).not.toThrow();
  });

  it("leaves out finished tasks when only open ones are wanted, wherever their boxes are", () => {
    const md = `# Login
## Task 1: Send a code
- [x] Write \`src/sms.ts\`
- [X] Test it
## Task 2: Page
1. [x] Draw it
2. [ ] Count visits
## Task 3: Roll out
### Steps
- [x] Switch it on
### Files
- \`deploy.sh\`
## Task 4: Roll back
Go back to mail addresses.
`;
    const titles = (options = {}) => parseMarkdownPlan(md, options).nodes.map(({ title }) => title);
    const all = ["Task 1: Send a code", "Task 2: Page", "Task 3: Roll out", "Task 4: Roll back"];
    expect(titles()).toEqual(all);
    expect(titles({ onlyOpen: true })).toEqual([all[1], all[3]]);
    const { edges } = parseMarkdownPlan(md, { onlyOpen: true });
    expect(edges).toEqual([{ from: "task-2-page", to: "task-4-roll-back" }]);

    // Without numbered tasks every heading counts, together with what is below it.
    const loose = "# Plan\n## Login\nBy phone.\n### Steps\n- [x] Page\n## Pay\n- [ ] Refund\n";
    const { nodes } = parseMarkdownPlan(loose, { onlyOpen: true });
    expect(nodes.map(({ title }) => title)).toEqual(["Pay"]);
    expect(parseMarkdownPlan("# Done\n- [x] All\n", { onlyOpen: true }).nodes).toEqual([]);
  });
});
