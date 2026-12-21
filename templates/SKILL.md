---

name: planlens
description: Low-token hybrid visual blueprint, multi-terminal native hooks, live reality check, and direct-to-terminal approval workbench.
---

# planlens Agent Protocol (Low-Token Hybrid)

Supports **Claude Code**, **Cursor**, **Codex CLI**, and **Gemini CLI / Antigravity**.

## 1. Plan Phase (Compact ≤1.5k tokens): Distill `.planlens/blueprint.json`

Quick cold start: `npx planlens init --from-plan` materializes an existing plan/spec or `git-auto` map into `.planlens/blueprint.json`, which you can then enrich.

Keep it crisp and grounded — never invent fake outputs:

- Pin `baseRef` to `git rev-parse HEAD` (never literal `"HEAD"`).
- Write `title`, `goal`, `summary`, `concreteExample`, and `assumptions` in the user's language.
- Per node: 1-sentence plain `summary`, `concreteExample` (`{ input, output }`), `behaviorDeltas[]` (concise observable changes), exact `expectedFiles` (scope drift boundary), and `verifyCmd` (avoid `-k "not ..."` / `--skip` filters).
- `behaviorProofs[]`: `{ label, kind: "io"|"command"|"config"|"preview", before?, after, source?, evidenceRunId? }`. Only attach `evidenceRunId` when referencing a real passing run in `.planlens/evidence.json` (the UI distinguishes verified evidence vs source-checked claims vs AI claims). For `kind: "preview"`, pointing `source` at a workspace image (`.png`/`.jpg`/`.webp`/`.gif`) renders the screenshot inline via `/api/artifact`.
- `tryIt` (optional live outcome sandbox for non-code review): `{ label, description?, cmd, inputPlaceholder?, presets?: [{ label, input, expectedHint? }] }`. `cmd` receives the user's input via `stdin` and `PLANLENS_TRY_INPUT` env var, letting the human test real outputs in 5 seconds without reading diffs.
- `assumptions[]`: ONLY genuine unspoken decisions with 2–3 `options`, `recommended`, `risk`, and compact `optionDetails[]` (`{ option, summary, behaviorBefore?, behaviorAfter, affectedNodeIds?, pros?, cons?, extraFiles? }`). Never dump execution steps (`Step 1`, `Commit`, `测试:`) into `assumptions`.
- `scenarios[]` (1–3 key walkthroughs): `{ id, title, kind: "happy"|"edge"|"failure", description, steps: [{ nodeId, title, input, rule, output, outcome? }] }`.

### Context Continuity Across Iterations (Anti-Drift)

- `.planlens/context.json` stores pinned project invariants (architecture, product, UI, quality, boundary rules with optional `paths` globs for scoped injection), token budget, and drift policy (`warn` | `block`).
- `.planlens/context-pack.md` is the compiled 4-tier context pack (Tier 1 pinned invariants + active ADR decisions with a 45% budget guardrail, Tier 2 direct upstream & active siblings, Tier 3 warm 1-line sealed iteration summaries + active milestones, Tier 4 anti-hallucination guardrails). Run `npx planlens context --sync` before starting a new requirement or after changing project rules/decisions so every AI session shares the exact same `Context-Rev`.
- Sealed iterations are archived under `.planlens/iterations/iter-N.md` with their delivered contracts and settled local ADRs — read them on demand only when modifying legacy modules.

## 2. Execution & Approval Phase (0 Extra Tokens)

Install native hooks once for your terminal(s):

```bash
npx planlens hook install --target auto   # or claude | cursor | codex | gemini | all
```
Capability matrix:

- **Claude Code** (`.claude/settings.local.json`): passive `PostToolUse` capture + blocking `PreToolUse(ExitPlanMode)` gate.
- **Gemini CLI / Antigravity** (`.gemini/settings.json`): passive `AfterTool` capture + blocking `BeforeTool(exit_plan_mode)` gate (`--format gemini`).
- **Cursor** (`.cursor/hooks.json`): passive `afterFileEdit` + `afterShellExecution` capture (no blocking gate; use `planlens wait` for approval).
- **Codex CLI** (`AGENTS.md` + optional `notify` snippet in `~/.codex/config.toml`): manual `planlens wait` / `planlens run`.

Multi-workspace isolation:

- Each server writes `.planlens/server.json` with its `workspaceId` and `port`. `wait`, `note`, `run`, and `hook` automatically target your current repo's server and refuse to cross-talk to another project.

Workflow loop:

- `planlens wait` — blocks until human confirms in the browser, prints structured feedback to `stdout` (rework notes, overrides, approvals).
- `planlens run --all-changed -- <cmd>` — streams output live and records objective evidence in `.planlens/evidence.json`.
- After addressing rework feedback, re-run verification so nodes self-heal from `needs_rework` back to `ready_for_review`.
