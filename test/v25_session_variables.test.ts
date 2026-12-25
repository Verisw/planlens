import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteCommand } from "../src/engine/knownCommands.js";
import { spawnPlanlensWorker } from "../src/engine/orca.js";
import { spawnCliRunner } from "../src/engine/runners.js";
import { createProject, type TestProject } from "./support/project.js";

/** What an AI tool tells the programs it starts about the session they belong to. */
const OF_THE_SESSION = [
  ...["CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_JOB_DIR", "CLAUDE_ENV_FILE"],
  ...["CLAUDE_PROJECT_DIR", "CLAUDE_PLUGIN_ROOT", "CLAUDE_PLUGIN_DATA", "CLAUDE_PLUGIN_OPTION_A"],
  ...["CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_EXECPATH", "CLAUDE_CODE_CHILD_SESSION"],
  ...["CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_BRIDGE_SESSION_ID", "CLAUDE_CODE_MESSAGING_TOKEN"],
  ...["CLAUDE_CODE_REMOTE", "CLAUDE_CODE_REMOTE_SESSION_ID"],
  ...["CODEX_SANDBOX", "CODEX_THREAD_ID", "CODEX_SESSION_ID", "CURSOR_TRACE_ID"],
  ...["CURSOR_PROJECT_DIR", "GEMINI_CLI", "GEMINI_PROJECT_DIR", "ANTIGRAVITY_AGENT"],
  ...["AGENT", "AI_AGENT", "ORCA_TERMINAL_HANDLE", "ORCA_PANE_KEY", "ORCA_AGENT_HOOK_TOKEN"],
  ...["ORCA_WORKTREE_ID", "PLANLENS_DISPATCH"],
];
/** What the owner has set: the account, the provider, the model, the tools of the project. */
const OF_THE_OWNER = [
  ...["CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK"],
  ...["CLAUDE_CODE_SUBAGENT_MODEL", "ANTHROPIC_API_KEY", "CODEX_HOME", "CODEX_API_KEY"],
  ...["CODEX_OSS_BASE_URL", "CURSOR_API_KEY", "CURSOR_CONFIG_DIR", "GEMINI_API_KEY"],
  ...["GEMINI_SANDBOX", "ORCA_USER_DATA_PATH", "VIRTUAL_ENV"],
];

let project: TestProject;
let env: Record<string, string>;
/** Written by the script, whoever runs it. */
let seen: string;
let script: string;

beforeEach(() => {
  project = createProject();
  seen = path.join(project.dir, ".planlens/seen.json");
  script = path.join(project.dir, ".planlens/look.cjs");
  project.write(
    ".planlens/look.cjs",
    `const names = ${JSON.stringify([...OF_THE_SESSION, ...OF_THE_OWNER])};
     const found = names.filter((name) => process.env[name]);
     require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(found));`,
  );
  env = Object.fromEntries([...OF_THE_SESSION, ...OF_THE_OWNER].map((name) => [name, name]));
  env.CLAUDE_PROJECT_DIR = project.dir;
});
afterEach(() => {
  vi.unstubAllEnvs();
  project.remove();
});

const read = (): string[] => JSON.parse(readFileSync(seen, "utf8"));
const stubAll = () => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
};

describe("what is started for the owner is no part of the session that started it", () => {
  it("runs a check the same way, whether an agent asks for it or has only stopped", async () => {
    const check = "node .planlens/look.cjs";
    project.write(".planlens/blueprint.json", {
      ...project.json(".planlens/blueprint.json"),
      nodes: [
        { id: "core", title: "Core", summary: "", expectedFiles: ["src/**"], verifyCmd: check },
      ],
    });
    noteCommand(project.dir, check, 1);
    expect(project.cli(["verify", "core"], { env }).status).toBe(0);
    expect(read()).toEqual(OF_THE_OWNER);
    rmSync(seen);

    project.write("src/core.ts", "export const v = 2;\n");
    const hook = (action: string, event: object) =>
      project.cli(["hook", action, "--target", "claude"], {
        env: { ...env, PLANLENS_DISPATCH: "" },
        input: { cwd: project.dir, session_id: "s", ...event },
      });
    const tool_input = { file_path: path.join(project.dir, "src/core.ts") };
    hook("post-tool", { hook_event_name: "PostToolUse", tool_name: "Edit", tool_input });
    hook("stop", { hook_event_name: "Stop" });
    await vi.waitFor(() => expect(existsSync(seen)).toBe(true), 20_000);
    expect(read()).toEqual(OF_THE_OWNER);
  });

  it("gives an AI that gets a request only the number of that request", async () => {
    stubAll();
    let status = "";
    await spawnCliRunner({
      cwd: project.dir,
      runner: {
        id: "look",
        label: "Look",
        kind: "cli",
        available: true,
        supportsModelSelection: false,
        resolvedPath: process.execPath,
        argsTemplate: [script],
      },
      prompt: "",
      requestId: "req-1",
      onUpdate: (patch) => {
        status = patch.status ?? status;
      },
    });
    await vi.waitFor(() => expect(status).toBe("done"), 20_000);
    expect(read()).toEqual(["PLANLENS_DISPATCH", ...OF_THE_OWNER]);
  });

  it("opens a project without anything of the session", async () => {
    stubAll();
    vi.stubEnv("PLANLENS_REGISTRY_PATH", path.join(project.dir, ".registry.json"));
    // It ends at once, so nobody waits for a service.
    await expect(
      spawnPlanlensWorker({ targetDir: project.dir, cliEntryPath: script }),
    ).rejects.toThrow("exited early");
    expect(read()).toEqual(OF_THE_OWNER);
  });
});
