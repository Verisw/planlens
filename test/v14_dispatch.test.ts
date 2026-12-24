import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Attention } from "../src/engine/attention.js";
import { MESSAGES } from "../ui/src/i18n.js";
import { describeServerError } from "../ui/src/serverErrors.js";
import { startServer } from "./support/compiledServer.js";
import { createProject, type TestProject } from "./support/project.js";

const TOKEN = `ghp_${"a1B2c3D4e5".repeat(3)}`;
const RULE = "Prices are whole cents.";
const NOTE = "The total is off by one cent.";

interface RequestReply {
  id: string;
  status: string;
  outputTail?: string;
}
interface Reply {
  status: number;
  text: string;
  body: {
    code?: string;
    detail?: string;
    error?: string;
    attention?: Attention;
    live?: { isPlanning?: true };
    request?: RequestReply;
    requests?: RequestReply[];
    deliveredToWaiters?: number;
    delivery?: {
      dispatch?: { status: string; runnerLabel?: string; requestId?: string; reason?: string };
    };
  };
}

let project: TestProject;
let tools: string;
let server: Awaited<ReturnType<typeof startServer>>;
const envBefore: Record<string, string | undefined> = {};

const setEnv = (key: string, value: string) => {
  envBefore[key] = process.env[key];
  process.env[key] = value;
};

beforeEach(async () => {
  project = createProject([
    { id: "core", title: "Core", type: "backend", summary: "", expectedFiles: ["src/core/**"] },
  ]);
  project.write("src/core/index.ts", "export {};\n");
  // Outside the project, so the stand-in AIs do not count as project changes.
  tools = mkdtempSync(path.join(tmpdir(), "planlens-dispatch-"));
  const script = (name: string, text: string) => {
    const file = path.join(tools, name);
    writeFileSync(file, text);
    chmodSync(file, 0o755);
    return file;
  };
  const echo = script(
    "echo.mjs",
    `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(path.join(tools, "received.txt"))}, process.argv[3] ?? "");
`,
  );
  const broken = script("broken", "#!/nonexistent/interpreter\n");
  // In two pieces, so that the file itself does not hold the token.
  const said = `Error: ${TOKEN.slice(0, 9)}""${TOKEN.slice(9)} is no login`;
  const failing = script("failing", `#!/bin/sh\necho Reading\necho "${said}" >&2\nexit 1\n`);
  const slow = script("slow", `#!/bin/sh\nwhile [ ! -e "${tools}/go" ]; do sleep 0.05; done\n`);
  const argsTemplate = ["--task", "{{prompt}}"];
  writeFileSync(
    path.join(tools, "runners.json"),
    JSON.stringify([
      { id: "echo-ai", label: "Echo AI", bin: echo, argsTemplate },
      { id: "broken-ai", label: "Broken AI", bin: broken, argsTemplate },
      { id: "failing-ai", label: "Failing AI", bin: failing, argsTemplate },
      { id: "slow-ai", label: "Slow AI", bin: slow, argsTemplate },
      {
        id: "missing-ai",
        label: "Missing AI",
        bin: "definitely-not-installed-planlens-xyz",
        argsTemplate,
      },
    ]),
  );
  setEnv("PLANLENS_RUNNERS_PATH", path.join(tools, "runners.json"));
  setEnv("PLANLENS_REGISTRY_PATH", path.join(tools, "registry.json"));
  writeRules();
  server = await startServer({ cwd: project.dir, port: 0 });
});

afterEach(async () => {
  // A stand-in AI that is still running would write into the deleted folder.
  writeFileSync(path.join(tools, "go"), "");
  await settled();
  await server.close();
  for (const [key, value] of Object.entries(envBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(tools, { recursive: true, force: true });
  project.remove();
});

const url = (route: string) => `${server.url.replace(/\/$/, "")}${route}`;
const post = async (route: string, body: object): Promise<Reply> => {
  const res = await fetch(url(route), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Reply["body"] };
};
const read = async (route: string) => (await fetch(url(route))).json();
const requests = async (): Promise<RequestReply[]> => {
  const body = (await (await fetch(url("/api/requests"))).json()) as { requests?: RequestReply[] };
  return body.requests ?? [];
};
async function settled(): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await requests()).every((item) => item.status !== "running")) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("A stand-in AI never finished");
}

const writeRules = () =>
  project.write(
    ".planlens/context.json",
    JSON.stringify({ invariants: [{ title: "Money", rule: RULE }] }),
  );
const breakRules = () => project.write(".planlens/context.json", '{ "invariants": [ broken');
const received = () => {
  try {
    return readFileSync(path.join(tools, "received.txt"), "utf8");
  } catch {
    return null;
  }
};
const sendBack = (dispatchRunnerId?: string, note = NOTE) =>
  post("/api/review", {
    decisions: [],
    nodeSignoffs: [{ nodeId: "core", action: "rework", note }],
    submitToTerminal: true,
    ...(dispatchRunnerId ? { dispatchRunnerId } : {}),
  });
const savedAction = () =>
  project.json<{ nodeSignoffs?: Array<{ action: string }> }>(".planlens/review.json")
    .nodeSignoffs?.[0]?.action;

/** The four ways to start an AI from the web page. */
const entries: Array<[string, (runnerId: string, extra?: object) => Promise<Reply>]> = [
  [
    "a new request",
    (runnerId, extra) =>
      post("/api/requests", {
        title: "Export",
        expectedOutcome: "A CSV file",
        runnerId,
        ...extra,
      }),
  ],
  [
    "the map of what is built",
    (runnerId, extra) => post("/api/blueprint/synthesize", { runnerId, ...extra }),
  ],
  [
    "one milestone",
    (runnerId, extra) => post("/api/nodes/dispatch", { nodeId: "core", runnerId, ...extra }),
  ],
  ["saved feedback", (runnerId) => sendBack(runnerId)],
];

/** Whoever only reads the project has no use for them. */
const withRules = entries.filter(([name]) => name !== "the map of what is built");

describe("sending saved feedback to an AI", () => {
  it("hands over the note together with the project rules", async () => {
    const reply = await sendBack("echo-ai");
    expect(reply.status).toBe(200);
    expect(reply.body.delivery?.dispatch).toMatchObject({
      status: "sent",
      runnerLabel: "Echo AI",
      requestId: expect.any(String),
    });
    await settled();
    expect(received()).toContain(NOTE);
    expect(received()).toContain(RULE);
  });

  it("keeps the verdict but starts nobody while the rules cannot be read", async () => {
    breakRules();
    const reply = await sendBack("echo-ai");
    expect(reply.status).toBe(200);
    expect(reply.body.delivery?.dispatch?.status).toBe("blocked");
    expect(reply.body.delivery?.dispatch?.reason).toContain("context.json");
    expect(savedAction()).toBe("rework");
    expect(await requests()).toEqual([]);
    expect(received()).toBeNull();
  });

  it.each(["missing-ai", "no-such-ai"])("keeps the verdict when %s cannot be used", async (id) => {
    const reply = await sendBack(id);
    expect(reply.status).toBe(200);
    expect(reply.body.delivery?.dispatch?.status).toBe("failed");
    expect(reply.body.delivery?.dispatch?.reason).toBeTruthy();
    expect(savedAction()).toBe("rework");
    expect(await requests()).toEqual([]);
  });

  it.each([undefined, "attached-terminal", "inbox-only"])(
    "says the feedback only went to the inbox with %s",
    async (id) => {
      expect((await sendBack(id)).body.delivery?.dispatch?.status).toBe("inbox");
    },
  );

  it("lets the page copy the same text, in the language it shows and without a secret", async () => {
    const copy = async (lang: string) => {
      const res = await fetch(url(`/api/feedback?lang=${lang}`));
      return ((await res.json()) as { feedback: string }).feedback;
    };
    await sendBack();
    const sent = readFileSync(path.join(project.dir, ".planlens/review-feedback.md"), "utf8");
    expect(await copy("zh")).toBe(sent);
    expect(await copy("en")).toContain(`The owner sent it back: ${NOTE}`);

    // Written down before anybody could know that it is a secret.
    const key = "Zq8vL2nR5tXw9KbM4cJd";
    await post("/api/review", { decisions: [], generalNotes: `Log in with ${key}` });
    expect(await copy("en")).toContain(key);
    project.write(".env", `STRIPE_API_KEY=${key}\n`);
    // The list of secrets is read again after a second.
    await expect.poll(() => copy("en"), { timeout: 5_000 }).toContain("Log in with [redacted]");
  });

  it("says when a waiting terminal took the feedback", async () => {
    const waiting = new AbortController();
    await fetch(url("/api/events?client=terminal"), { signal: waiting.signal });
    try {
      const reply = await sendBack("echo-ai");
      expect(reply.body.delivery?.dispatch?.status).toBe("waiting_terminal");
      expect(await requests()).toEqual([]);
    } finally {
      waiting.abort();
    }
  });
});

describe("every way to start an AI", () => {
  it.each(entries)("reports a failed start in the answer to %s", async (_name, start) => {
    const { body } = await start("broken-ai");
    const id = body.request?.id ?? body.delivery?.dispatch?.requestId;
    expect(body.request?.status ?? body.delivery?.dispatch?.status).toBe("failed");
    const stored = (await requests()).find((item) => item.id === id);
    expect(stored?.status).toBe("failed");
    expect(stored?.outputTail).toBeTruthy();
  });

  it.each(withRules)("includes the project rules in %s", async (_name, start) => {
    expect((await start("echo-ai")).status).toBeLessThan(300);
    await settled();
    expect(received()).toContain(RULE);
  });

  it.each(withRules.slice(0, 2))("asks before %s goes out without the rules", async (_n, start) => {
    breakRules();
    const held = await start("echo-ai");
    expect(held.status).toBe(409);
    expect(held.body.code).toBe("CONTEXT_RULES_UNREADABLE");
    expect(await requests()).toEqual([]);

    expect((await start("echo-ai", { forceDispatch: true })).status).toBe(201);
    await settled();
    expect(received()).toBeTruthy();
  });
});

describe("an AI that ends without having done it", () => {
  it("is in the list of the page, of all projects and of the terminal until it is put away", async () => {
    const { body } = await post("/api/nodes/dispatch", { nodeId: "core", runnerId: "failing-ai" });
    const requestId = body.request!.id;
    await settled();
    const listed = async () => {
      const { attention } = (await read("/api/state")) as Reply["body"];
      const { fleet } = (await read("/api/fleet")) as {
        fleet: Array<{ attentionItems: Array<{ kind: string; title: string; summary: string }> }>;
      };
      return {
        page: attention!.now.filter(({ kind }) => kind === "task"),
        projects: fleet[0]!.attentionItems.filter(({ kind }) => kind === "task"),
        terminal: project
          .cli(["status"])
          .stdout.split("\n")
          .filter((it) => /没做成/.test(it)),
      };
    };
    const reason = "Error: [redacted] is no login";
    expect(await listed()).toMatchObject({
      page: [{ requestId, nodeId: "core", title: "Core", runner: "Failing AI", reason }],
      projects: [{ title: "Core", summary: `Failing AI · ${reason}` }],
      terminal: [`  - AI 没做成：Core (core)，Failing AI：${reason}`],
    });

    const putAway = () => post("/api/review/handled", { eventIds: [requestId] });
    expect((await putAway()).body.attention!.now.map(({ kind }) => kind)).not.toContain("task");
    expect(await listed()).toEqual({ page: [], projects: [], terminal: [] });
    expect((await putAway()).status).toBe(400);
  });
});

describe("an AI that maps the project", () => {
  it("is the only one at it, as the page is told", async () => {
    const ask = () => post("/api/blueprint/synthesize", { runnerId: "slow-ai" });
    const isPlanning = async () => ((await read("/api/state")) as Reply["body"]).live?.isPlanning;
    expect(await isPlanning()).toBeUndefined();
    // Two tabs, or a second click before the page has heard of the first.
    const both = await Promise.all([ask(), ask()]);
    expect(both.map(({ status }) => status).sort()).toEqual([201, 409]);
    const refused = await ask();
    expect(refused.body).toMatchObject({ code: "PLAN_IN_WORK", detail: "Slow AI" });
    expect(describeServerError(MESSAGES.zh, refused.body)).toContain("已经有 AI 在画了：Slow AI");
    expect([await isPlanning(), (await requests()).length]).toEqual([true, 1]);

    writeFileSync(path.join(tools, "go"), "");
    await settled();
    expect(await isPlanning()).toBeUndefined();
    expect((await ask()).status).toBe(201);
  });
});

describe("a token typed into the web page", () => {
  const stored = () =>
    readdirSync(path.join(project.dir, ".planlens"), { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) => path.join(item.parentPath ?? item.path, item.name))
      .filter((file) => readFileSync(file, "utf8").includes(TOKEN));

  it.each<[string, () => Promise<Reply>]>([
    ["a sent-back note", () => sendBack("echo-ai", `Use ${TOKEN} to log in`)],
    [
      "a new request",
      () =>
        post("/api/requests", {
          title: `Export with ${TOKEN}`,
          expectedOutcome: `A CSV file, key ${TOKEN}`,
          relationNote: `after ${TOKEN}`,
          runnerId: "echo-ai",
        }),
    ],
    [
      "an extra instruction",
      () =>
        post("/api/nodes/dispatch", {
          nodeId: "core",
          runnerId: "echo-ai",
          extraInstruction: `Log in with ${TOKEN}`,
        }),
    ],
  ])("is masked everywhere when it is in %s", async (_name, start) => {
    const reply = await start();
    expect(reply.status).toBeLessThan(300);
    await settled();
    expect(reply.text).not.toContain(TOKEN);
    expect(received()).toContain("[redacted]");
    expect(received()).not.toContain(TOKEN);
    expect(stored()).toEqual([]);
  });

  it("is masked in a background rule, and refused as a forbidden word", async () => {
    const save = (rule: object) =>
      post("/api/context?lang=en", { version: "1", invariants: [rule] });
    const saved = await save({ title: `Log in ${TOKEN}`, rule: `Always send ${TOKEN}.` });
    expect(saved.status).toBe(200);
    expect(saved.text).not.toContain(TOKEN);
    // The page shows this answer, so it is in the language of the page.
    expect(saved.text).not.toMatch(/\p{Script=Han}/u);
    expect(stored()).toEqual([]);

    const refused = await save({ title: "Keys", rule: "No keys in code.", forbid: [TOKEN] });
    expect(refused.status).toBe(400);
    expect(refused.text).not.toContain(TOKEN);
    expect(stored()).toEqual([]);
  });

  it("is masked in a commit message and in the name of a delivery", async () => {
    const accept = async (file: string) => {
      project.write(file, "export const n = 1;\n");
      const reply = await post("/api/review", {
        decisions: [],
        nodeSignoffs: [{ nodeId: "core", action: "accepted" }],
      });
      expect(reply.status).toBe(200);
    };
    await accept("src/core/a.ts");
    const archived = await post("/api/iterations/archive", { label: `First ${TOKEN}` });
    expect(archived.status).toBe(200);
    expect(archived.text).not.toContain(TOKEN);

    const committed = await post("/api/delivery/commit", { message: `Log in with ${TOKEN}` });
    expect(committed.status).toBe(200);
    expect(committed.text).not.toContain(TOKEN);
    expect(project.git("log", "-1", "--format=%B").trim()).toBe("Log in with [redacted]");
    expect(stored()).toEqual([]);
  });

  it("is masked in the files of a new project", async () => {
    const created = await post("/api/projects/create", {
      mode: "local-folder",
      parentDir: tools,
      name: "fresh",
      title: `Fresh ${TOKEN}`,
      goal: `Sync with ${TOKEN}`,
    });
    const { pid } = JSON.parse(created.text) as { pid?: number };
    try {
      expect(created.status).toBe(201);
      expect(readFileSync(path.join(tools, "fresh", "README.md"), "utf8")).toContain("[redacted]");
      const leaked = readdirSync(tools, { recursive: true, withFileTypes: true })
        .filter((item) => item.isFile())
        .map((item) => path.join(item.parentPath ?? item.path, item.name))
        .filter((file) => readFileSync(file, "utf8").includes(TOKEN));
      expect(leaked).toEqual([]);
    } finally {
      if (pid) process.kill(pid, "SIGTERM");
    }
  });
});
