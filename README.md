<div align="center">

# PlanLens

**Local-only blueprint visualizer, objective verification & long-horizon context workbench for AI coding agents.**

Turn sprawling AI plans and black-box diffs into an interactive dependency graph, explicit human decision cards, live outcome verification, folded iteration capsules, and deterministic 4-tier anti-drift context — running strictly on `127.0.0.1` with **zero runtime dependencies** and **no required third-party terminal**.

[English](README.md) · [简体中文](README.zh-CN.md)

[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18-18181b?style=flat-square)](https://nodejs.org/)
[![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-16a34a?style=flat-square)](package.json)
[![Local-Only](https://img.shields.io/badge/bind-127.0.0.1%20only-2563eb?style=flat-square)](#security-guarantees)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-52525b?style=flat-square)](LICENSE)

<br />

<img src="docs/assets/workbench-dag-en.png" alt="PlanLens Obsidian Studio dark mode — Interactive DAG and Node Inspector" width="100%" />

</div>

---

## Why PlanLens?

When you work with AI coding agents across long sessions or multiple parallel tasks, code lands fast — **but human comprehension falls behind**:

| Before (wall-of-text plans & blind diffs)                  | After (`planlens`)                                                                                                                                                             |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 500-line Markdown plans bury critical choices inside prose | **Interactive DAG** with plain-language summaries, origins, causal lineage & concrete I/O examples                                                                             |
| Implicit agent assumptions silently ship as bugs           | **Structured decision cards** (`low` / `medium` / `high` risk) with options, impact preview & 1-click `Approve` / `Override` / `Reject`                                        |
| Agent claims _"all tests pass, done!"_ without proof       | **Objective reality check**: Git diff tracking, `evidence.json` test runs, auto-reverify healing & diff-added-line honesty scanner (`TODO` / `mock` / `stub`)                  |
| Unplanned file edits slip past review unnoticed            | **Explainable scope drift**: shows what commit/change caused each unplanned file, why it changed & smart target-node assignment                                                |
| Long projects suffer from context rot & repeated mistakes  | **Deterministic 4-tier context engine**: path-scoped invariants, warm 1-line sealed iterations, cold archives (`.planlens/iterations/iter-N.md`) & 45% Tier-1 budget guardrail |
| Endless tabs and manual copy-paste back to agent terminals | **Live two-way loop**: approve/request changes in the browser and stream feedback straight back to your terminal (`planlens wait`) or dispatch to any CLI runner               |

---

## Full 6-Stage Development Lifecycle

PlanLens is not just a plan viewer — you can drive an entire project lifecycle from one local cockpit:

```mermaid
flowchart LR
  A["1. Decide\n(assumptions & options)"] --> B["2. Dispatch\n(any AI CLI or terminal)"]
  B --> C["3. Build & Track\n(live DAG + file edits)"]
  C --> D["4. Verify\n(auto-reverify + Try-It)"]
  D --> E["5. Sign-off\n(accept / rework cascade)"]
  E --> F["6. Deliver & Fold\n(local commit + iter-N capsule)"]
  F -.->|"cross-iteration edges\n& settled cold archive"| A
```

- **Auto-reverify healing:** When an already-accepted node's exclusive code changes and a `verifyCmd` is configured, PlanLens re-runs verification in the background. Passing checks automatically keep the node `Accepted` — zero pointless re-approval clicks. Only failures or honesty warnings bring it back to your attention.
- **Iteration delivery folding:** Completing a local commit (via **Delivery** or clicking **Seal accepted**) folds finished milestones into a single **Delivered Iteration Capsule** while keeping cross-iteration causal arrows pointing into your next round of requirements.

---

## Visual Tour

### Dual Studio Themes (Obsidian Dark & Paper Light)

<p align="center">
  <img src="docs/assets/workbench-light-en.png" alt="PlanLens Paper Light Studio theme" width="100%" />
</p>

### Iteration Folding & Cross-Iteration Lineage

Delivered milestones fold cleanly into compact emerald capsules with commit hashes and expand on demand, preserving exact upstream dependencies into Iteration 2+.

<p align="center">
  <img src="docs/assets/iteration-folding-en.png" alt="PlanLens Iteration Folding — Iteration 1 capsule connected to Iteration 2" width="100%" />
</p>

### 4-Tier Context & Anti-Drift Center

Zero extra LLM tokens: deterministic path-scoped rules, locked ADR ledger with one-click promote-to-rule, `Context-Rev` stamping, and a 100-point consistency health audit.

<p align="center">
  <img src="docs/assets/context-center-en.png" alt="PlanLens Context & Anti-Drift Center with global and path-scoped invariants" width="100%" />
</p>

---

## 3-Second Quickstart (No Git Required)

```bash
# Run directly from source
git clone https://github.com/Verisw/planlens.git
cd planlens
npm install && npm run build
node dist/cli.js --demo
```

Opens an interactive bilingual demo workbench at `http://127.0.0.1:4310/` with **zero disk writes** and **no Git repository required**. Toggle **`EN`** / **`中文`** anytime in the top bar (or append `?lang=en` / `?lang=zh`).

---

## Standalone First — Works With Any Terminal & AI Agent

**PlanLens does NOT require Orca or any proprietary desktop app.** Every core feature runs standalone in any local Git repository or folder:

| Agent / Environment               | How It Connects                                        | Capabilities                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Claude Code**                   | `planlens hook install --target claude`                | Passive `PostToolUse` evidence capture + blocking `PreToolUse(ExitPlanMode)` approval gate + `claude -p` runner                                             |
| **Gemini CLI / Antigravity**      | `planlens hook install --target gemini`                | Passive `AfterTool` capture + blocking `BeforeTool(exit_plan_mode)` gate + `agy -p` / `gemini -p` runners                                                   |
| **Cursor**                        | `planlens hook install --target cursor`                | Passive `afterFileEdit` & `afterShellExecution` capture + `planlens wait` loop                                                                              |
| **Codex CLI**                     | `planlens wait` / `codex exec` runner                  | Structured feedback stream + background runner auto-detection                                                                                               |
| **Custom CLI Runner**             | `.planlens/runners.json` or `~/.planlens/runners.json` | Register any executable with `argsTemplate: ["--prompt", "{{prompt}}"]` and optional `modelArgsTemplate` / `models`                                         |
| **Per-Runner Model Selection**    | New Requirement, Node Dispatch, Synthesis & Launch     | Choose a model per runner (live Orca discovery, built-in presets, or custom IDs) with `--model` forwarding and independent per-runner `localStorage` memory |
| **Manual / Inbox Only**           | Built-in `Inbox Only` runner                           | Writes full prompt + Context Pack markdown to `.planlens/request-*.md` for copy-paste                                                                       |
| **Orca _(optional enhancement)_** | Auto-detected if `orca` CLI is installed               | Unlocks 1-click worktree attach/create, visible agent terminal tabs, focus-window button & auto-closing terminals on node acceptance / re-dispatch          |

### Initialize a Real Project

```bash
cd /path/to/your/repo

# Create .planlens/blueprint.json (pinned to HEAD SHA) and copy SKILL.md
node /path/to/planlens/dist/cli.js init --skill

# Optional: materialize an existing Markdown plan or Git diff into a blueprint
node /path/to/planlens/dist/cli.js init --from-plan

# Start the local workbench
node /path/to/planlens/dist/cli.js open

# Install native terminal hooks (auto-detects installed tools)
node /path/to/planlens/dist/cli.js hook install --target auto
```

---

## Long-Horizon Context Engineering (0 Extra LLM Tokens)

Inspired by Anthropic's Context Engineering principles, Claude Code scoped rules, Cursor `.mdc` globs, Cline Memory Bank, and append-only ADRs — adapted cleanly to PlanLens's deterministic blueprint graph:

| Tier                        | Contents                                                                                                                         | Long-Horizon Strategy                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Tier 1 · Pinned Memory**  | Goal, baseline (`baseRef`/`HEAD`), global & **path-scoped invariants** (`paths: ["ui/src/**"]`), active ADRs, `Context-Rev` hash | **45% budget guardrail**; irrelevant scoped rules are skipped automatically per target node |
| **Tier 2 · Active Context** | Direct upstream nodes (2 hops), behavior deltas, file boundaries & active/unsettled sibling nodes                                | Always kept focused on the task at hand so parallel agents don't collide                    |
| **Tier 3 · Milestone Map**  | Sealed iterations (**1 warm summary line per iteration**) + remaining active nodes                                               | Steep compaction (`full` → `compact` → `minimal`) under `tokenBudget` (`800–8000`)          |
| **Tier 4 · Guardrails**     | Anti-hallucination rules & cold archive pointers (`.planlens/iterations/iter-N.md`)                                              | Read legacy contracts & settled local ADRs strictly on demand                               |

- **100-Point Consistency Audit:** Flags stale accepted evidence, outdated `Context-Rev` on running tasks, active rework, unfilled nodes, overlapping `expectedFiles`, scope drift, missing `verifyCmd`, and Tier-1 memory bloat (`tier1_bloat`).
- **Drift Policy (`warn` | `block`):** Optionally block dispatching new requirements until high-severity drift is resolved (with an explicit override checkbox).

---

## CLI Reference

| Command                                                                              | Description                                                                                              |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `planlens` / `planlens open [--port 4310] [--plan plan.md] [--no-open] [--readonly]` | Start the local workbench server on `127.0.0.1`                                                          |
| `planlens --demo [--port 4310] [--no-open]`                                          | Launch zero-disk-write interactive demo mode                                                             |
| `planlens init [--from-plan] [--skill [dir]]`                                        | Initialize `.planlens/blueprint.json` pinned to `HEAD` SHA and optionally install `SKILL.md`             |
| `planlens wait [--timeout <sec>] [--json]`                                           | Block until browser approval/new requirement arrives; print structured JSON/Markdown to `stdout`         |
| `planlens run [--node <id>] [--all-changed] -- <cmd...>`                             | Stream command output live and record objective test evidence to `.planlens/evidence.json`               |
| `planlens verify --cmd "<cmd>" [--node <id>] [--all-changed]`                        | Run `<cmd>`, append evidence, and exit with `<cmd>`'s exit code                                          |
| `planlens status [--json] [--plan plan.md]`                                          | Print reconciled node states, honesty warnings & scope drift (exits `2` on failure/drift, `0` otherwise) |
| `planlens context [--sync] [--json]`                                                 | Audit context health (`Context-Rev`) and sync `.planlens/context-pack.md` (exits `2` when drifted)       |
| `planlens hook install --target <auto\|claude\|cursor\|codex\|gemini\|all>`          | Install passive capture & optional approval-gate hooks                                                   |
| `planlens note [--node <id>] "<message>"`                                            | Stream a live progress note to the workbench activity feed                                               |

---

## Full Bilingual Support (English & 简体中文)

PlanLens supports **English and Simplified Chinese end to end** — not just UI labels:

- Complete key-parity dictionary across UI (`test/i18n.test.ts` enforces 100% key symmetry and non-empty strings in both `en` and `zh`).
- Built-in demo blueprint overlays in both languages.
- Localized backend runner labels, semantic relation labels, requirement/dispatch/synthesis prompts, commit message suggestions, delivery summaries, and iteration archive files based on active UI locale (`?lang=en` / `?lang=zh`).
- Automated test guard verifies **zero CJK leakage** in English backend runners and prompt builders.

---

## Security Guarantees

- **Loopback-only binding:** Binds strictly to `127.0.0.1` (never `0.0.0.0`).
- **`Host` & `Origin` protection:** Rejects non-loopback `Host` or `Origin` headers with `403` to prevent DNS rebinding and cross-origin attacks.
- **Zero telemetry / zero external calls:** All blueprint parsing, Git checks, honesty scanning, context compilation, and local commits stay 100% on your machine.
- **Safe process execution:** Git and custom runners are invoked via `execFile` / `spawn` with `shell: false` (no shell interpolation); `verifyCmd` execution from UI asks for explicit confirmation.
- **Non-destructive workspace management:** Removing a workspace from the Fleet only stops its local PlanLens server and unregisters it from `~/.planlens/registry.json` — it **never** deletes source code, Git worktrees, or `.planlens/` records.
- **Local-only delivery commit:** Delivery commits run `git commit` locally excluding `.planlens/`, and never push or merge to remote branches automatically.
- **Read-only & demo isolation:** `--readonly` blocks all mutating APIs (`403`); `--demo` performs zero filesystem writes.

---

## Development & Testing

```bash
npm install
npm run smoke    # builds server + UI, type-checks UI, runs CLI check & Vitest suite
```

All 20 test suites (114 tests) cover schema validation, Git diff inspection, honesty scanning, rework cascades, shared-file ownership transfer, Fleet proxy isolation, workspace detach, Orca terminal GC (against an isolated mock CLI), auto-reverify healing, iteration folding/archiving, 4-tier context engineering, bilingual parity, and UI design-system guards.

---

## Project Layout

```text
src/
  cli.ts                     # CLI entry point (open, init, wait, run, verify, status, context, hook, note)
  server/httpServer.ts       # Localhost HTTP + SSE server, auto-reverify, iteration sealing, terminal GC, Fleet proxy
  engine/
    schema.ts                # Blueprint, Iteration, Review & Evidence strict validators
    reconciler.ts            # Deterministic node state, rework cascade, shared-file transfer & auto-heal
    contextManager.ts        # 4-tier compiler, path-scoped rules, warm/cold folding, ADR settlement & audit
    runners.ts               # Multi-AI runner discovery, semantic edge matching & bilingual prompt builders
    delivery.ts              # Local-only delivery readiness & commit helper
    scopeDriftExplainer.ts   # Explainable commit-level scope drift attribution
    honestyScanner.ts        # Diff-added-line TODO/mock/stub scanner (non-test files)
    gitInspector.ts          # Safe execFile Git inspection & merge-base tracking
    fleetRegistry.ts         # Multi-workspace registry (~/.planlens/registry.json)
    orca.ts                  # Optional Orca CLI integration & owned terminal handle GC
ui/src/                      # React 19 + Tailwind CSS v4 studio UI (Obsidian dark & Paper light)
templates/SKILL.md           # Agent protocol template for Claude Code / Cursor / Codex / Gemini
test/                        # 20 Vitest suites (114 tests)
docs/assets/                 # Publication screenshots
```

---

## License

[GNU General Public License v3.0 (GPL-3.0)](LICENSE) © 2026 Verisw / planlens contributors
