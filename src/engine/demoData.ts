/* planlens-ignore-file */
import { listAttention } from "./attention.js";
import { viewCards } from "./cards.js";
import type { Crew } from "./crews.js";
import type { ExampleView } from "./exampleViews.js";
import type { GitSnapshot } from "./gitInspector.js";
import type { HonestyFinding } from "./honestyScanner.js";
import type { OtherWork } from "./otherWork.js";
import { reconcileState, type WorkbenchSnapshot } from "./reconciler.js";
import {
  type Blueprint,
  type EvidenceFile,
  type EvidenceRun,
  hashStatement,
  type NodeSignoff,
  type ReviewDecision,
  type ReviewFile,
  reconcileReviewDecisions,
} from "./schema.js";
import type { ProjectSnapshot } from "./workspace.js";

const DEMO_BASE_TIME = "2026-12-19T19:40:00.000Z";
const DEMO_EDIT_MS = Date.parse("2026-12-19T19:45:00.000Z");
const DEMO_EVIDENCE_TIME = "2026-12-19T19:48:30.000Z";
const DEMO_REVIEW_TIME = "2026-12-19T19:42:00.000Z";

const APPROVED_ASSUMPTION_STATEMENT =
  "Use exponential backoff with 200ms base delay, 3 max attempts, and +/-20% jitter.";

const DEMO_BLUEPRINT: Blueprint = {
  version: "1.0",
  title: "Checkout Payment Retry",
  goal: "Recover gracefully from transient payment gateway timeouts without double-charging customers.",
  baseRef: "main",
  createdAt: DEMO_BASE_TIME,
  source: "blueprint-json",
  nodes: [
    {
      id: "retry-policy",
      title: "Retry Policy & Backoff",
      summary:
        "Classify retryable gateway errors (429, 502, 503, timeouts) and compute jittered exponential backoff delays.",
      expectedFiles: ["src/payments/retryPolicy.ts", "test/payments/retryPolicy.test.ts"],
      verifyCmd: "npm test -- test/payments/retryPolicy.test.ts",
      assumptions: [
        {
          id: "a-backoff-curve",
          statement: APPROVED_ASSUMPTION_STATEMENT,
          risk: "low",
          options: ["200ms base / 3 attempts", "500ms base / 4 attempts"],
          recommended: "200ms base / 3 attempts",
        },
      ],
    },
    {
      id: "idempotency-store",
      title: "Idempotency Key Store",
      summary:
        "Persist checkout attempt keys with a 24h TTL so retried charges return the original receipt instead of billing twice.",
      expectedFiles: ["src/payments/idempotencyStore.ts"],
      verifyCmd: "npm test -- test/payments/idempotencyStore.test.ts",
    },
    {
      id: "gateway-client",
      title: "Payment Gateway Adapter",
      summary:
        "Attach Idempotency-Key header and AbortSignal timeout to outgoing gateway charge requests.",
      expectedFiles: ["src/payments/gatewayClient.ts", "test/payments/gatewayClient.test.ts"],
      verifyCmd: "npm test -- test/payments/gatewayClient.test.ts",
      assumptions: [
        {
          id: "a-timeout-budget",
          statement:
            "Per-attempt HTTP timeout should be 4000ms so worst-case checkout latency stays under 15s.",
          risk: "high",
          options: [
            "4000ms per attempt (max ~13.4s)",
            "2500ms per attempt (max ~8.9s)",
            "8000ms per attempt (max ~25.4s)",
          ],
          recommended: "4000ms per attempt (max ~13.4s)",
        },
      ],
    },
    {
      id: "checkout-controller",
      title: "Checkout Retry Controller",
      summary:
        "Orchestrate retry loop inside checkout submit endpoint and return 202 Accepted when retries are exhausted on pending charges.",
      expectedFiles: ["src/checkout/retryController.ts"],
      verifyCmd: "npm test -- test/checkout/retryController.test.ts",
      assumptions: [
        {
          id: "a-exhausted-http",
          statement:
            "Return 503 with Retry-After header when all retry attempts fail with transient errors.",
          risk: "medium",
          options: ["503 with Retry-After header", "202 queued for async webhook retry"],
          recommended: "503 with Retry-After header",
        },
      ],
    },
    {
      id: "retry-metrics",
      title: "Retry Telemetry & Alerts",
      summary:
        "Emit structured counters for retry attempts, recovered charges, and exhausted failures.",
      expectedFiles: ["src/telemetry/retryMetrics.ts"],
      verifyCmd: "npm test -- test/telemetry/retryMetrics.test.ts",
    },
  ],
  edges: [
    { from: "retry-policy", to: "idempotency-store", label: "attempt index" },
    { from: "retry-policy", to: "gateway-client", label: "backoff schedule" },
    { from: "idempotency-store", to: "checkout-controller", label: "dedup key" },
    { from: "gateway-client", to: "checkout-controller", label: "charge result" },
    { from: "checkout-controller", to: "retry-metrics", label: "attempt events" },
  ],
};

const DEMO_REVIEW: ReviewFile = {
  blueprintVersion: "1.0",
  reviewedAt: DEMO_REVIEW_TIME,
  overallStatus: "pending_review",
  decisions: [
    {
      assumptionId: "a-backoff-curve",
      nodeId: "retry-policy",
      statementHash: hashStatement(APPROVED_ASSUMPTION_STATEMENT),
      action: "approve",
      selectedOption: "200ms base / 3 attempts",
    },
  ],
  generalNotes: "Keep gateway timeout conservative for mobile checkouts.",
};

const DEMO_GIT: GitSnapshot = {
  isGitRepo: true,
  branch: "feat/checkout-payment-retry",
  headSha: "d4e7a91c",
  baseRef: "main",
  baseRefIsLiteralHead: false,
  files: [
    {
      path: "src/payments/retryPolicy.ts",
      status: "added",
      additions: 46,
      deletions: 0,
      mtimeMs: DEMO_EDIT_MS,
    },
    {
      path: "test/payments/retryPolicy.test.ts",
      status: "added",
      additions: 38,
      deletions: 0,
      mtimeMs: DEMO_EDIT_MS,
    },
    {
      path: "src/payments/idempotencyStore.ts",
      status: "added",
      additions: 34,
      deletions: 0,
      mtimeMs: DEMO_EDIT_MS,
    },
    {
      path: "src/payments/gatewayClient.ts",
      status: "modified",
      additions: 21,
      deletions: 6,
      mtimeMs: DEMO_EDIT_MS,
    },
    {
      path: "package.json",
      status: "modified",
      additions: 2,
      deletions: 0,
      mtimeMs: DEMO_EDIT_MS,
    },
  ],
};

const DEMO_EVIDENCE: EvidenceFile = {
  runs: [
    {
      id: "demo-run-retry-policy",
      nodeId: "retry-policy",
      cmd: "npm test -- test/payments/retryPolicy.test.ts",
      exitCode: 0,
      durationMs: 184,
      finishedAt: DEMO_EVIDENCE_TIME,
      gitHead: "d4e7a91c",
      outputTail:
        "RUN v3.2.7\n ✓ test/payments/retryPolicy.test.ts (6 tests) 18ms\n Test Files  1 passed (1)\n      Tests  6 passed (6)\n",
    },
    {
      id: "demo-run-idempotency",
      nodeId: "idempotency-store",
      cmd: "npm test -- test/payments/idempotencyStore.test.ts",
      exitCode: 0,
      durationMs: 142,
      finishedAt: DEMO_EVIDENCE_TIME,
      gitHead: "d4e7a91c",
      outputTail:
        "RUN v3.2.7\n ✓ test/payments/idempotencyStore.test.ts (2 tests) 11ms\n Test Files  1 passed (1)\n      Tests  2 passed (2)\n",
    },
  ],
};

const DEMO_FINDINGS: HonestyFinding[] = [
  {
    path: "src/payments/idempotencyStore.ts",
    line: 13,
    marker: "TODO",
    snippet: "// TODO: replace in-memory Map with Redis SET NX EX",
  },
  {
    path: "src/payments/idempotencyStore.ts",
    line: 14,
    marker: "mock",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: intentional demo code snippet
    snippet: "const mockIdempotencyKey = `idem_${orderKey}`;",
  },
];

const DEMO_DIFFS: Record<string, string> = {
  "src/payments/retryPolicy.ts": `diff --git a/src/payments/retryPolicy.ts b/src/payments/retryPolicy.ts
new file mode 100644
--- /dev/null
+++ b/src/payments/retryPolicy.ts
@@ -0,0 +1,22 @@
+const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
+
+export interface RetryDecision {
+  retry: boolean;
+  delayMs: number;
+}
+
+export function computeRetryDecision(
+  status: number,
+  attempt: number,
+  maxAttempts = 3,
+  baseDelayMs = 200,
+  jitterFactor = 0.2,
+): RetryDecision {
+  if (attempt >= maxAttempts || !RETRYABLE_STATUSES.has(status)) {
+    return { retry: false, delayMs: 0 };
+  }
+  const exponential = baseDelayMs * 2 ** (attempt - 1);
+  const jitter = 1 + (Math.random() * 2 - 1) * jitterFactor;
+  return { retry: true, delayMs: Math.round(exponential * jitter) };
+}
`,
  "test/payments/retryPolicy.test.ts": `diff --git a/test/payments/retryPolicy.test.ts b/test/payments/retryPolicy.test.ts
new file mode 100644
--- /dev/null
+++ b/test/payments/retryPolicy.test.ts
@@ -0,0 +1,14 @@
+import { describe, expect, it } from "vitest";
+import { computeRetryDecision } from "../../src/payments/retryPolicy.js";
+
+describe("computeRetryDecision", () => {
+  it("retries 503 with exponential backoff", () => {
+    const res = computeRetryDecision(503, 2, 3, 200, 0);
+    expect(res).toEqual({ retry: true, delayMs: 400 });
+  });
+
+  it("does not retry 400 validation errors", () => {
+    expect(computeRetryDecision(400, 1)).toEqual({ retry: false, delayMs: 0 });
+  });
+});
`,
  "src/payments/idempotencyStore.ts": `diff --git a/src/payments/idempotencyStore.ts b/src/payments/idempotencyStore.ts
new file mode 100644
--- /dev/null
+++ b/src/payments/idempotencyStore.ts
@@ -0,0 +1,17 @@
+const seenKeys = new Map<string, string>();
+
+export interface ReserveResult {
+  state: "acquired" | "duplicate";
+  key: string;
+}
+
+export async function reserve(orderKey: string): Promise<ReserveResult> {
+  const existing = seenKeys.get(orderKey);
+  if (existing) {
+    return { state: "duplicate", key: existing };
+  }
+  // TODO: replace in-memory Map with Redis SET NX EX
+  const mockIdempotencyKey = \`idem_\${orderKey}\`;
+  seenKeys.set(orderKey, mockIdempotencyKey);
+  return { state: "acquired", key: mockIdempotencyKey };
+}
`,
  "src/payments/gatewayClient.ts": `diff --git a/src/payments/gatewayClient.ts b/src/payments/gatewayClient.ts
--- a/src/payments/gatewayClient.ts
+++ b/src/payments/gatewayClient.ts
@@ -8,10 +8,17 @@ export async function charge(params: ChargeParams) {
-  const res = await fetch(GATEWAY_URL, {
+  const controller = new AbortController();
+  const timeout = setTimeout(() => controller.abort(), 4000);
+  try {
+    const res = await fetch(GATEWAY_URL, {
+      signal: controller.signal,
+      headers: {
+        "Content-Type": "application/json",
+        "Idempotency-Key": params.idempotencyKey,
+      },
       method: "POST",
       body: JSON.stringify(params),
-  });
+    });
+    return await res.json();
+  } finally {
+    clearTimeout(timeout);
+  }
 }
`,
  "package.json": `diff --git a/package.json b/package.json
--- a/package.json
+++ b/package.json
@@ -12,6 +12,8 @@
   "dependencies": {
+    "pino": "^9.6.0",
+    "zod": "^3.24.2",
     "express": "^4.21.2"
   }
 }
`,
};

type DemoExample = Pick<
  ExampleView,
  "title" | "check" | "state" | "result" | "caught" | "isConfirmed" | "about"
>;

/** An example of the demo project. Nothing runs it: what it showed is written down here. */
function demoExample(number: number, paths: string[], example: DemoExample): ExampleView {
  const isBroken = example.state === "failed";
  return {
    exampleId: `demo-example-${number}`,
    label: `EX-00${number}`,
    base: `demo000${number}`,
    contentId: `demo-content-${number}`,
    kind: "run" in example.check ? "command" : "http",
    showsResult: true,
    isRetired: false,
    paths,
    counts: true,
    rules: [],
    runsByItself: true,
    isBroken,
    ...(isBroken ? { advice: "fix" as const } : {}),
    ...example,
  };
}

const passed = (output: string) => ({
  state: "passed" as const,
  result: { at: DEMO_EVIDENCE_TIME, outcome: "passed" as const, output },
});

const RETRY_POLICY = { nodeId: "retry-policy", title: "Retry Policy & Backoff" };

const DEMO_EXAMPLES: ExampleView[] = [
  demoExample(1, ["src/payments/retryPolicy.ts"], {
    title: "A busy gateway is tried again after a short wait",
    check: { run: "npm run retry -- 503 2", expect: { equals: "retry after 400 ms" } },
    about: RETRY_POLICY,
    isConfirmed: true,
    ...passed("retry after 400 ms"),
  }),
  demoExample(2, ["src/payments/idempotencyStore.ts"], {
    title: "The same order is never charged twice",
    check: { run: "npm run charge-twice -- ord_8812", expect: { equals: "charged once" } },
    about: { nodeId: "idempotency-store", title: "Idempotency Key Store" },
    isConfirmed: true,
    state: "failed",
    result: {
      at: DEMO_EVIDENCE_TIME,
      outcome: "failed",
      output: "charged twice",
      explanation: 'Line 1 should be "charged once" but is "charged twice".',
    },
  }),
  demoExample(3, ["src/payments/retryPolicy.ts"], {
    title: "A declined card is not tried again",
    check: { run: "npm run retry -- 402 1", expect: { equals: "give up" } },
    about: RETRY_POLICY,
    isConfirmed: false,
    ...passed("give up"),
    caught: {
      at: DEMO_REVIEW_TIME,
      output: "retry after 200 ms",
      explanation: 'Line 1 should be "give up" but is "retry after 200 ms".',
    },
  }),
  demoExample(4, ["src/payments/gatewayClient.ts"], {
    title: "A charge can be looked up",
    check: {
      serve: "npm run gateway:sandbox",
      request: { method: "GET", path: "/charges/ch_123" },
      expect: { json: { status: "succeeded" } },
    },
    about: { nodeId: "gateway-client", title: "Payment Gateway Adapter" },
    isConfirmed: true,
    ...passed('{"chargeId":"ch_123","status":"succeeded"}'),
  }),
];

/** Nobody has recorded anything about the demo project besides its plan and its examples. */
function complete(snapshot: WorkbenchSnapshot): ProjectSnapshot {
  const known = { ...snapshot, rules: [], events: [], deadEnds: [] };
  return { ...snapshot, attention: listAttention(known), cards: viewCards(known, []) };
}

/** What goes on in the demo: the owner has told one agent what they want, and that leads others. */
export function createDemoWork(locale: "zh" | "en"): { otherWork: OtherWork[]; crews: Crew[] } {
  const say = (zh: string, en: string) => (locale === "zh" ? zh : en);
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  const charge = say("修同一笔订单会扣两次款", "Stop charging the same order twice");
  const timeout = say("超时后取消请求", "Cancel a request that takes too long");
  const lead = "demo";
  return {
    otherWork: [
      {
        name: "fix/double-charge",
        task: charge,
        crew: lead,
        isRunning: true,
        openFiles: 2,
        at: minutesAgo(1),
        nodeIds: ["idempotency-store", "checkout-controller"],
      },
      {
        name: "feat/gateway-timeout",
        title: timeout,
        earlier: [say("给每次扣款加上编号", "Give every charge a key")],
        at: minutesAgo(26),
        nodeIds: ["gateway-client"],
      },
    ],
    crews: [
      {
        lead,
        name: "Claude Code",
        asked: say(
          "重复扣款和超时这两件，今晚做完",
          "Get the double charge and the timeout done tonight",
        ),
        tasks: [
          { title: charge, state: "running", at: minutesAgo(40) },
          {
            title: say("给退款也补上编号", "Give every refund a key as well"),
            state: "waiting",
            at: minutesAgo(12),
          },
          {
            title: timeout,
            state: "done",
            at: minutesAgo(26),
            result: say(
              "4 秒没回应就取消，已提交，等合进来",
              "Cancelled after 4 seconds; committed, waiting to be merged",
            ),
          },
        ],
      },
    ],
  };
}

export function createDemoSnapshot(): ProjectSnapshot {
  return complete(
    reconcileState({
      blueprint: structuredClone(DEMO_BLUEPRINT),
      review: structuredClone(DEMO_REVIEW),
      evidence: structuredClone(DEMO_EVIDENCE),
      git: structuredClone(DEMO_GIT),
      findings: structuredClone(DEMO_FINDINGS),
      examples: structuredClone(DEMO_EXAMPLES),
      mode: { demo: true, readonly: false },
    }),
  );
}

export function getDemoDiff(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return DEMO_DIFFS[normalized] ?? "";
}

export function applyDemoReview(
  current: WorkbenchSnapshot,
  incoming: ReviewDecision[],
  generalNotes: string,
  incomingSignoffs?: NodeSignoff[],
): ProjectSnapshot {
  const mergedById = new Map<string, ReviewDecision>();
  for (const decision of current.review?.decisions ?? []) {
    mergedById.set(decision.assumptionId, decision);
  }
  for (const decision of incoming) {
    mergedById.set(decision.assumptionId, { ...decision });
  }

  const mergedSignoffs = new Map<string, NodeSignoff>();
  for (const signoff of current.review?.nodeSignoffs ?? []) {
    mergedSignoffs.set(signoff.nodeId, signoff);
  }
  for (const signoff of incomingSignoffs ?? []) {
    mergedSignoffs.set(signoff.nodeId, { ...signoff });
  }
  const nodeSignoffs = Array.from(mergedSignoffs.values());

  const candidateReview: ReviewFile = {
    blueprintVersion: current.blueprint.version,
    reviewedAt: new Date().toISOString(),
    overallStatus: "pending_review",
    decisions: Array.from(mergedById.values()),
    ...(nodeSignoffs.length > 0 ? { nodeSignoffs } : {}),
    generalNotes,
  };

  const reconciled = reconcileReviewDecisions(current.blueprint, candidateReview);
  const nextReview: ReviewFile = {
    ...candidateReview,
    decisions: reconciled.decisions,
    overallStatus: reconciled.overallStatus,
  };

  const runs: EvidenceRun[] = [...current.projectEvidence];
  for (const node of current.nodes) {
    if (node.latestEvidence) {
      runs.push(node.latestEvidence);
    }
  }

  const findings: HonestyFinding[] = [];
  const seenFindings = new Set<string>();
  for (const node of current.nodes) {
    for (const finding of node.findings) {
      const key = `${finding.path}:${finding.line}:${finding.marker}`;
      if (!seenFindings.has(key)) {
        seenFindings.add(key);
        findings.push(finding);
      }
    }
  }

  return complete(
    reconcileState({
      blueprint: current.blueprint,
      review: nextReview,
      evidence: { runs },
      git: current.git,
      findings,
      examples: current.examples,
      mode: { ...current.mode },
    }),
  );
}
