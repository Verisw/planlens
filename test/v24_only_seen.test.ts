import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EvidenceRun } from "../src/engine/schema.js";
import { loadWorkspaceSnapshot } from "../src/engine/workspace.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { describeOwner } from "../ui/src/statusLines.js";
import type { ReconciledNode } from "../ui/src/types.js";
import { createProject, type TestProject } from "./support/project.js";

const CHECK = "npx vitest run test/core.test.ts";
const TESTS = "npx vitest run test/export.test.ts";
const FAILED = "Tests  1 failed | 3 passed (4)";

let project: TestProject;
beforeEach(() => {
  project = createProject([
    { id: "core", title: "存储", summary: "", expectedFiles: ["src/**"], verifyCmd: CHECK },
    { id: "export", title: "导出", summary: "", expectedFiles: ["pkg/**"] },
  ]);
});
afterEach(() => project.remove());

/** What Claude Code tells after a command. It sends no exit code unless the command failed. */
function ran(command: string, output: string, exitCode = 0): void {
  const result = project.cli(["hook", "post-tool", "--target", "claude", "--lang", "zh"], {
    input: {
      cwd: project.dir,
      session_id: "s",
      hook_event_name: exitCode === 0 ? "PostToolUse" : "PostToolUseFailure",
      tool_name: "Bash",
      tool_use_id: `t-${Math.random()}`,
      tool_input: { command },
      ...(exitCode === 0
        ? { tool_response: { stdout: output, stderr: "", interrupted: false } }
        : { error: `Exit code ${exitCode}\n${output}` }),
    },
  });
  expect(result.status, result.stderr).toBe(0);
}
const runsOf = (nodeId: string): number[] =>
  existsSync(`${project.dir}/.planlens/evidence.json`)
    ? project
        .json<{ runs: EvidenceRun[] }>(".planlens/evidence.json")
        .runs.filter((run) => run.nodeId === nodeId)
        .map(({ exitCode }) => exitCode)
    : [];
const levelOf = async (nodeId: string) => {
  const { nodes } = await loadWorkspaceSnapshot(project.dir);
  return nodes.find(({ id }) => id === nodeId)!.checks.level;
};

describe("a failure that only the output shows", () => {
  it("is no result for work without a check of its own, as no pass would ever take it back", async () => {
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    ran(`${TESTS} 2>&1 | tail -5`, FAILED);
    ran(`python3 - <<'EOF'\nprint("changes a file")\nEOF\n${TESTS}`, FAILED);
    expect(runsOf("export")).toEqual([]);
    expect(await levelOf("export")).toBe("none");
  });

  it("counts when the terminal said so, until the same command passes", async () => {
    project.write("pkg/deep/util.ts", "export const u = 2;\n");
    ran(TESTS, FAILED, 1);
    expect(await levelOf("export")).toBe("failed");
    ran(TESTS, "Tests  4 passed (4)");
    expect(runsOf("export")).toEqual([1, 0]);
    expect(await levelOf("export")).toBe("self");
  });

  it("is none where the terminal said that all went well, whatever the output talks about", async () => {
    project.write("src/core.ts", "export const v = 2;\n");
    ran(
      CHECK,
      "Failed to fetch /orders: 503\nretried after 3 failed attempts\nTests  4 passed (4)",
    );
    expect(runsOf("core")).toEqual([0]);
    expect(await levelOf("core")).toBe("self");
    // Nor is a word at the start of a line one, where a pipe hides how it went.
    ran(`${CHECK} | tail -3`, "Failed to fetch /orders: 503\nTests  4 passed (4)");
    expect(runsOf("core")).toEqual([0]);
  });

  it("counts for work with a check of its own, which runs again by itself", () => {
    project.write("src/core.ts", "export const v = 2;\n");
    ran(`${CHECK} 2>&1 | tail -5`, FAILED);
    ran("npx vitest run | tail -5", FAILED);
    expect(runsOf("core")).toEqual([1, 1]);
  });
});

it("names a command that is a whole script by its beginning", () => {
  const failing = [`cd web && npx vitest run ${"test/some_long_name.test.ts ".repeat(40)}`];
  const node = { id: "n", title: "导出", humanState: "in_progress", openBecause: { failing } };
  const line = describeOwner(MESSAGES.zh, node as unknown as ReconciledNode, "zh");
  expect(line!.text).toMatch(/^没过的是：cd web && npx vitest run .+…$/);
  expect(line!.text.length).toBeLessThan(110);
});
