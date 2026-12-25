import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProject, type TestProject } from "./support/project.js";

let project: TestProject;
let home: string;
beforeEach(() => {
  project = createProject();
  home = path.join(project.dir, ".planlens/home");
  mkdirSync(path.join(home, ".planlens"), { recursive: true });
  // Stand in for the tools of a Mac, so that a test builds and opens nothing.
  tool(
    "xcrun",
    '[ "$1" = --find ] && exit 0; while [ "$1" != -o ]; do shift; done; echo app > "$2"',
  );
  tool("codesign", "exit 0");
  tool("pkill", "exit 1");
  tool("pgrep", "exit 1");
  tool(
    "open",
    `env > "$HOME/opened-with"; [ "$1" = -n ] && echo '{"isVisible":true}' > "$HOME/.planlens/menubar.json"`,
  );
});
afterEach(() => project.remove());

function tool(name: string, script: string): void {
  const file = path.join(home, "bin", name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
}
const menubar = (...args: string[]) =>
  project.cli(["menubar", ...args], {
    env: {
      HOME: home,
      PATH: `${path.join(home, "bin")}:${process.env.PATH}`,
      CLAUDE_CODE_SESSION_ID: "s",
    },
  });
const app = () => path.join(home, "Applications/PlanLens.app");
const inApp = (file: string) => readFileSync(path.join(app(), "Contents", file), "utf8");

describe.runIf(process.platform === "darwin")("PlanLens in the menu bar of a Mac", () => {
  it("is built here, knows how to open the projects, and can be taken away", () => {
    const { status, stdout } = menubar();
    expect(status, stdout).toBe(0);
    expect(stdout).toContain("右上角");
    expect(stdout).not.toContain("挡住");
    expect(JSON.parse(inApp("Resources/planlens.json"))).toEqual({
      node: process.execPath,
      cli: expect.stringMatching(/dist\/cli\.js$/),
      lang: "zh",
    });
    expect(inApp("Info.plist")).toContain("<string>PlanLens</string>");
    expect(existsSync(path.join(app(), "Contents/Resources/PlanLens.icns"))).toBe(true);
    expect(readdirSync(path.dirname(app()))).toEqual(["PlanLens.app"]);
    // It outlives the session of the agent that installed it.
    const surroundings = readFileSync(path.join(home, "opened-with"), "utf8");
    expect(surroundings).toContain(`HOME=${home}`);
    expect(surroundings).not.toContain("CLAUDE_CODE_SESSION_ID");

    expect(menubar("--remove").stdout).toContain("拿掉了");
    expect(existsSync(app())).toBe(false);
    expect(menubar("--remove").stdout).toContain("本来就没装");
  });

  it("says so when the Mac has no room for it", () => {
    tool("open", `echo '{"isVisible":false}' > "$HOME/.planlens/menubar.json"`);
    expect(menubar().stdout).toContain("挡住");
    expect(menubar("--lang", "en").stdout).toContain("no room");
    expect(JSON.parse(inApp("Resources/planlens.json")).lang).toBe("en");
  });

  it("does not claim that nothing was changed when only the opening failed", () => {
    tool("open", "exit 1");
    const { status, stdout } = menubar();
    expect(status).toBe(1);
    expect(stdout).toContain("装好了，但没能打开它");
    expect(existsSync(app())).toBe(true);
  });

  it("keeps the one there is when a new one cannot be built", () => {
    menubar();
    tool("xcrun", '[ "$1" = --find ] && exit 0; echo "error: no such module" >&2; exit 1');
    const { status, stdout } = menubar();
    expect(status).toBe(1);
    expect(stdout).toContain("error: no such module");
    expect(inApp("MacOS/PlanLens")).toBe("app\n");
    expect(readdirSync(path.dirname(app()))).toEqual(["PlanLens.app"]);

    tool("xcrun", "exit 1");
    expect(menubar().stdout).toContain("xcode-select --install");
  });
});
