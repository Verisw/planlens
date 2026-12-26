#!/usr/bin/env node
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { guardKeyOf } from "./engine/attribution.js";
import { type Baseline, readBaseline } from "./engine/baseline.js";
import { describeAdvice, describeSetup } from "./engine/brokenWork.js";
import { interruptChecks, withCheckTurn } from "./engine/checkTurn.js";
import { readCode, removeLeftovers } from "./engine/codeHash.js";
import {
  buildProjectContextSnapshot,
  listUnreadableRules,
  loadProjectContextConfig,
  syncContextPackToDisk,
} from "./engine/contextManager.js";
import { droppedText, runDeadEndCommand } from "./engine/deadEnds.js";
import { withoutStack } from "./engine/exampleCheck.js";
import {
  describeOrigin,
  describeResult,
  runExampleCommand,
  tellToWait,
  verdictOf,
} from "./engine/exampleCommands.js";
import { describeLack } from "./engine/exampleResults.js";
import { type ExampleItem, type ExampleResult, runExamples } from "./engine/exampleRunner.js";
import { eraseExample, findExampleRecords, loadExamples } from "./engine/exampleStore.js";
import { findExample } from "./engine/examples.js";
import { type ExampleView, loadExampleViews } from "./engine/exampleViews.js";
import { listUnconfirmed } from "./engine/failedApproach.js";
import { formatTerminalBanner } from "./engine/feedback.js";
import { findService, isLiving, listKnownProjects } from "./engine/fleetRegistry.js";
import { keepRecordsPrivate } from "./engine/gitExclude.js";
import { getBranchMergeBase, getHeadSha } from "./engine/gitInspector.js";
import {
  detectInstalledTerminals,
  generateCodexConfigTomlSnippet,
  type HookScope,
  type HookTarget,
  listHookInstalls,
  planHookFiles,
  removeHookFiles,
  TERMINALS,
  type TerminalName,
  writeHookFiles,
} from "./engine/hookInstall.js";
import {
  appendEvidenceRecord,
  extractToolActivity,
  followUpCheck,
  listOpenedFolders,
  listVerifyCommands,
  parseHookPayload,
} from "./engine/hooks.js";
import {
  appendJournalEvents,
  type JournalEntry,
  readJournal,
  sharedFolder,
} from "./engine/journal.js";
import { noteDeclaredCommands } from "./engine/knownCommands.js";
import { maskKnownSecrets, maskKnownSecretsDeep } from "./engine/knownSecrets.js";
import {
  findMarkdownPlan,
  type MarkdownPlan,
  readMarkdownPlan,
} from "./engine/markdownFallback.js";
import {
  type EraseHit,
  eraseFromRecords,
  eraseRecord,
  findInRecords,
  MIN_ERASED_LENGTH,
} from "./engine/memoryPurge.js";
import { quoteMemoryText, safeId } from "./engine/memoryText.js";
import { installMenuBar, removeMenuBar } from "./engine/menuBar.js";
import { failsOwnCheck, waitsForChoice, whyNotPassed } from "./engine/milestoneChecks.js";
import { listMilestones, type Milestone } from "./engine/milestoneIndex.js";
import { spawnPlanlensWorker } from "./engine/orca.js";
import { readMisses } from "./engine/passNotes.js";
import { tellPlanElsewhere } from "./engine/planElsewhere.js";
import { runMapCommand } from "./engine/projectMap.js";
import { maintainProjectMemory } from "./engine/projectMemory.js";
import {
  commandFromProjectRoot,
  findProjectRoot,
  isInside,
  markProject,
  projectRootOrDefault,
  realFolder,
  resolveSessionProject,
} from "./engine/projectRoot.js";
import {
  groupByCommand,
  listDueChecks,
  listDueExamples,
  listWordings,
  mayRunExamples,
  runQueuedChecks,
  withoutRepeats,
} from "./engine/queuedChecks.js";
import { buildResumeBrief, renderResume } from "./engine/resume.js";
import { type CommandResult, runRuleCommand } from "./engine/ruleCommands.js";
import { eraseRule, loadRules } from "./engine/ruleStore.js";
import { findRule } from "./engine/rules.js";
import { loadRequests } from "./engine/runners.js";
import type { Blueprint, BlueprintNode } from "./engine/schema.js";
import {
  isPlanlensOnPath,
  planlensCommand,
  projectCommand,
  quoteArg,
} from "./engine/selfCommand.js";
import {
  answerSessionHook,
  answerToolHook,
  guessTerminal,
  type HookCall,
  isFirstReport,
  queueSessionChecks,
} from "./engine/sessionDelivery.js";
import { onEndRequest } from "./engine/shellCommand.js";
import { describeGap, formatStatusReport, needsRepair } from "./engine/statusReport.js";
import {
  findReusableRuns,
  leaveOutNotStarted,
  listChanged,
  resolveTargetNodeIds,
  runVerification,
  watchCode,
} from "./engine/verifier.js";
import {
  loadBlueprintFromDisk,
  loadEvidenceFromDisk,
  loadStrictBlueprint,
  loadWorkspaceSnapshot,
  updateBlueprintFile,
  withoutStarter,
} from "./engine/workspace.js";
import {
  type ActivityEvent,
  type PlanlensServer,
  type RequestSubmissionEvent,
  type ReviewSubmissionEvent,
  startServer,
} from "./server/httpServer.js";

const DEFAULT_PORT = 4310;
/** What a shell reports for a command that Ctrl-C ended. */
const INTERRUPTED_EXIT_CODE = 130;

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const HELP_TEXT = `planlens — Keeps a long project built with AI on track: management, progress and coordination in one place

Usage:
  planlens [open] [--port 4310] [--plan plan.md] [--no-open] [--readonly]
  planlens --demo [--port 4310] [--no-open]
  planlens up
  planlens menubar [--remove]
  planlens init [--from-plan [--plan <file>]] [--skill [dir]] [--lang zh|en]
  planlens map [show | set < map.json] [--lang zh|en]
  planlens wait [--port 4310] [--plan plan.md] [--no-open] [--json] [--timeout <sec>]
  planlens note "<message>" [--node <id>] [--port 4310]
  planlens run [--node <id>] [--all-changed] [--port 4310] [--plan plan.md] -- <cmd...>
  planlens hook <post-tool|notify|session-start|stop|install|remove> [--target <terminal>] [--global] [--print] [--cmd "<prefix>"] [--port 4310]
  planlens verify [<milestone or example>...] [--force]
  planlens verify --cmd "<cmd>" [--node <id>] [--all-changed] [--force]
  planlens context [--sync] [--node <id>] [--json] [--plan plan.md] [--lang zh|en]
  planlens resume [--json] [--lang zh|en]
  planlens rule set "<text>" [--title "<text>"] [--path <path>]... [--not-for "<text>"] [--forbid "<text>"]...
                    [--quote "<owner's words>"] [--from <id>[@<version>]]...
  planlens rule set ["<new text>"] --id <id> --base <version> [options as above]
  planlens rule show (<id>... | --for <path>...) [--json]
  planlens rule list [--all] [--json]
  planlens rule retire <id> --base <version> [--reason "<why>"]
  planlens rule undo <id> --base <version>
  planlens example add [--node <id>] [--path <path>]... < example.json
  planlens example set <id> --base <version> [--quote "<owner's words>"] < example.json
  planlens example list [<id>...] [--all] [--json]
  planlens example drop <id> [--base <version>] [--reason "<why>"]
  planlens deadend add "<approach>" --reason "<why>" [--path <path>]...
  planlens deadend list [--all] [--json]
  planlens deadend (confirm | retract) <id> [--reason "<why>"]
  planlens memory list [--all] [--json]
  planlens memory milestones [--json]
  planlens memory retract <id> [--reason "<why>"]
  planlens memory purge [<id>]
  planlens status [--json] [--plan plan.md] [--lang zh|en]

Commands:
  open      Start local workbench server on 127.0.0.1 and open browser (default)
  up        Start the workbench of every project that had one when the computer went down. One that
            was ended with Ctrl-C or removed from the list of projects stays closed
  menubar   Put PlanLens in the menu bar of a Mac: how all projects stand and who is at what, at a
            glance, and each project in a window of its own. It is built on this computer, which
            takes Apple's command line tools. --remove takes it away again
  init      Create an empty plan, .planlens/blueprint.json, that starts at the current commit, and
            report the packages, commands and rule files the project already has. Changes none of
            its files, and leaves .planlens/ out of commits on this computer. A plan in Markdown
            is named, but never used by itself
            Pass --from-plan to take that one over, or the one --plan names, without the tasks
            whose boxes are all ticked. Milestones that are there already are never replaced
            Pass --skill [dir] to copy the agent manual, SKILL.md and BLUEPRINT.md (default: .planlens/)
  map       What the project already consists of and what builds on what, as an agent found it in the
            code. Alone it prints how to write one
            show: print the one there is, to change it and store it again
            set: check what is piped in against the current commit and store it. Replaces the parts
                 of an earlier map; open milestones and what the owner judged stay as they are
  wait      Block until the human confirms a review in the browser, then print feedback to stdout
            Attaches to an already-running server on --port or starts one automatically
  note      Push a live progress note to the running workbench activity stream
  run       Transparently wrap any terminal command, stream stdout/stderr live, and record evidence
  hook      Multi-terminal native integration (Claude Code, Codex, Antigravity, Gemini CLI, Cursor)
            post-tool: read hook JSON from stdin, record edits/test runs, and tell the agent what the
                       project recorded about the files it just edited
            notify: record Codex CLI turn-complete notifications from argv or stdin
            session-start: give a new, resumed or compacted agent session the resume brief as
                       context. When the owner writes something that sounds like a lasting
                       requirement, keep that sentence in the journal and remind the agent of it
            stop: run the checks of the milestones the agent changed in the background. Only
                       commands that already ran in this project on this computer are run that way
            install: merge hooks into detected/selected terminal configs. They speak up from the
                     next session on, with --global in every project that uses PlanLens
            remove: take them out again and leave everybody else's settings as they are
  verify    With ids: run the check of a milestone and the examples made for it, or one example.
            Without: whatever has no result for the code as it is now and may run by itself.
            A milestone's passed result for exactly the same code is reused. Exits 1 if anything
            failed. With --cmd: run that command, record it for a milestone and exit with its code
  context   Print what an agent is sent with a task, in numbers, and what needs a look. --sync
            writes the text to .planlens/context-pack.md
            Exits 2 if something serious needs a look; else 0
  resume    Print where the project stands: rules, progress, next step, failed approaches
  rule      What the owner wants from now on, not just for one task. Every agent session gets it
            set: write a rule down, or change one. A change has to name the version it was based
                 on (--base), so that nobody's change gets lost
            show: whole rules by id, or all that apply to a file (--for)
            list: all rules by title; --all includes those no longer in force
            retire: stop sending a rule. undo: take back its last change
  example   "Run it like this, this should come out": what shows that a feature works. It runs again
            whenever the code changes, as soon as it has passed. Once the owner has confirmed it
            on the page, a command can only propose another wording. Without a subcommand it
            prints how to write one
            add: store what is piped in, one JSON object or a list, and run each once
            set: replace the fields the JSON names. What the owner confirmed holds until the owner
                 decides about the new wording
            list: state and title of each, or with ids everything about them; --all includes those
                  the owner removed and those of other branches
            drop: take back a proposal
  deadend   Approaches that do not work and why, so that nobody tries them again
            confirm: something the program noticed really is a dead end. retract: it is not
  memory    Long-term development journal, shared by all worktrees of this repository
            list: show active records; --all includes withdrawn and settled ones
            milestones: everything built so far, on any branch, to check a new task against
            retract: withdraw an agent-written approach or lesson (human records: use the workbench)
            purge: erase text for good, by the id of a rule, example or record, or wherever a
                   value occurs
  status    Print how things stand in one sentence, then what needs the owner, how each milestone
            and module stands, and changes that are not in the plan
            Exits 2 if something fails, cannot run, was sent back or is outside of the plan; else 0

Options:
  --demo          Start interactive demo mode (no Git repo required, zero disk writes)
  --port <n>      Port to bind on 127.0.0.1 (default: 4310; 0 picks an ephemeral port)
  --project <dir> Project folder (default: the nearest one at or above the current folder;
                  "init" always uses the current folder)
  --plan <file>   Plan to use instead of .planlens/blueprint.json, in JSON or Markdown
  --no-open       Do not automatically open the browser
  --readonly      Disable write actions (review saving & verify runs) in the UI
  --skill [dir]   Copy the agent manual, SKILL.md and BLUEPRINT.md, into <dir> (default: .planlens)
  --timeout <sec> Optional timeout in seconds for "wait" (0 = wait indefinitely)
  --cmd <cmd>     Verification shell command to execute (default: the milestone's verifyCmd)
  --force         Run a milestone's check again even if nothing changed since it passed (verify)
  --node <id>     Milestone that the evidence, progress note or example belongs to
  --all-changed   Attach verification evidence to all nodes with changed files
                  (or record a project-level run if 0 nodes have changed files)
  --target <t>    Terminal for hooks: auto|all|claude|codex|antigravity|gemini|cursor
  --global        The hooks for every project on this computer (hook install / hook remove)
  --print         Print generated hook config JSON without writing disk (hook install)
  --sync          Write compiled context pack to .planlens/context-pack.md (context)
  --id <id>       The rule to change (rule set)
  --base <v>      The version you have read, as "rule show" and "example list <id>" print it
                  (rule set|retire|undo / example set|drop)
  --title <text>  Short title (rule set, default: the first sentence)
  --path <path>   File or pattern it is about, repeatable (rule set / deadend add / example add;
                  default: the files of the milestone, or the whole project)
  --not-for <t>   Where the rule does not apply (rule set)
  --forbid <text> Text that new code must not contain, repeatable (rule set)
  --quote <text>  What the owner said, word for word (rule set / example set)
  --from <id>[@<version>]
                  Rule or sentence of the owner that this rule replaces, repeatable; a rule needs
                  the version you have read (rule set)
  --for <path>    File to show the rules of, repeatable (rule show)
  --reason <text> Why it does not work or why it is withdrawn (rule / example / deadend / memory)
  --lang <l>      Output language: zh|en (init / hook install / status / context / resume / verify /
                  rule / example / deadend; default zh)
  --all           Include what is no longer in force (rule / example / deadend / memory list)
  --json          Print raw JSON output (status / wait / context / resume / rule show|list /
                  example list / deadend list / memory list|milestones)
  -v, --version   Print version and exit
  -h, --help      Print this help message and exit
`;

function readPackageVersion(): string {
  const pkgPath = path.join(PACKAGE_ROOT, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
  return pkg.version ?? "0.0.0";
}

const VALUE_FLAGS = new Set([
  "--port",
  "--project",
  "--plan",
  "--cmd",
  "--node",
  "--timeout",
  "--target",
  "--id",
  "--base",
  "--title",
  "--path",
  "--not-for",
  "--forbid",
  "--quote",
  "--from",
  "--for",
  "--reason",
  "--lang",
]);
const BOOL_FLAGS = new Set([
  "--demo",
  "--no-open",
  "--readonly",
  "--force",
  "--all-changed",
  "--from-plan",
  "--print",
  "--global",
  "--sync",
  "--all",
  "--json",
  "--help",
  "-h",
  "--version",
  "-v",
]);

function hasSkillFlag(rawArgs: string[]): boolean {
  for (const token of rawArgs) {
    if (token === "--") break;
    if (token === "--skill" || token.startsWith("--skill=")) {
      return true;
    }
  }
  return false;
}

function findFirstPositionalBeforeSkill(rawArgs: string[]): string | undefined {
  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i];
    if (token === "--") return undefined;
    if (token === "--skill" || token.startsWith("--skill=")) {
      return undefined;
    }
    if (VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (
      BOOL_FLAGS.has(token) ||
      token.startsWith("--port=") ||
      token.startsWith("--plan=") ||
      token.startsWith("--cmd=") ||
      token.startsWith("--node=") ||
      token.startsWith("--timeout=") ||
      token.startsWith("--target=")
    ) {
      continue;
    }
    if (token.startsWith("-")) {
      continue;
    }
    return token;
  }
  return undefined;
}

function extractOptionalSkillFlag(rawArgs: string[]): {
  args: string[];
  skillRequested: boolean;
  skillDir?: string;
} {
  if (!hasSkillFlag(rawArgs)) {
    return { args: rawArgs, skillRequested: false };
  }

  const firstPositional = findFirstPositionalBeforeSkill(rawArgs);
  if (firstPositional !== "init") {
    throw new Error('--skill is only valid with the "init" command.');
  }

  const args: string[] = [];
  let skillRequested = false;
  let skillDir: string | undefined;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const token = rawArgs[i];
    if (token === "--") {
      args.push(...rawArgs.slice(i));
      break;
    }
    if (token === "--skill") {
      skillRequested = true;
      const next = rawArgs[i + 1];
      if (next !== undefined) {
        if (next.trim().length === 0) {
          throw new Error("Invalid --skill value: directory path cannot be empty.");
        }
        if (!next.startsWith("-")) {
          skillDir = next;
          i += 1;
        }
      }
      continue;
    }
    if (token.startsWith("--skill=")) {
      skillRequested = true;
      const value = token.slice("--skill=".length).trim();
      if (value.length === 0) {
        throw new Error("Invalid --skill value: directory path cannot be empty.");
      }
      skillDir = value;
      continue;
    }
    args.push(token);
  }

  return { args, skillRequested, skillDir };
}

/** Undefined when the call names none. */
function parsePort(raw?: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --port value: "${raw}". Expected integer 0-65535.`);
  }
  const port = Number.parseInt(raw, 10);
  if (port < 0 || port > 65535) {
    throw new Error(`Invalid --port value: ${port}. Expected integer 0-65535.`);
  }
  return port;
}

function openBrowser(url: string): void {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "linux" ? "xdg-open" : null;
  if (!command) return;

  try {
    const child = spawn(command, [url], {
      detached: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      // Ignore missing opener binary (e.g. headless Linux)
    });
    child.unref();
  } catch {
    // Ignore browser launch errors
  }
}

function formatActivityLogLine(event: ActivityEvent, zh: boolean): string | null {
  const { kind, message, path: file = message, exitCode = "?", durationMs = 0 } = event;
  const time = new Date(event.ts).toLocaleTimeString("en-GB", { hour12: false });
  const about = event.nodeId ? ` [${event.nodeId}]` : "";
  const line = (chinese: string, english: string) => `[${time}] ${zh ? chinese : english}`;
  switch (kind) {
    case "file_changed":
      return line(`文件改了：${file}`, `file changed: ${file}`);
    case "blueprint_updated":
      return line(`计划或记录改了：${file}`, `plan or records changed: ${file}`);
    case "verify_start":
      return line(`开始检查${about}：${message}`, `check starts${about}: ${message}`);
    case "verify_done":
      return line(
        `检查完${about}：${message}，退出码 ${exitCode}，${durationMs} 毫秒`,
        `check ends${about}: ${message}, exit=${exitCode}, ${durationMs} ms`,
      );
    case "terminal_connected":
    case "terminal_disconnected":
      return line(message, message);
    case "agent_note":
      return line(`消息${about}：${message}`, `note${about}: ${message}`);
    default:
      return null;
  }
}

function parseTimeoutSeconds(raw?: string): number {
  if (raw === undefined) return 0;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`Invalid --timeout value: "${raw}". Expected non-negative integer seconds.`);
  }
  return Number.parseInt(raw, 10);
}

/** Starts what went down with the computer again, one after the other, where it was. */
async function runUp(locale: "zh" | "en"): Promise<number> {
  const zh = locale === "zh";
  const projects = listKnownProjects();
  if (projects.length === 0) {
    console.log(
      zh
        ? "还没有要打开的项目。先在一个项目里运行 planlens。"
        : "There is no project to open yet. Run planlens in one first.",
    );
  }
  let hasFailed = false;
  for (const { cwd, name, port, env, plan } of projects) {
    try {
      const { url, alreadyRunning } = await spawnPlanlensWorker({
        targetDir: cwd,
        port,
        env,
        plan,
        waitMs: UP_LIMIT_MS,
      });
      const [was, is] = zh ? ["已经开着", "打开了"] : ["is already open", "is open"];
      console.log(`${name} ${alreadyRunning ? was : is}${zh ? "：" : ": "}${url}`);
    } catch (err) {
      hasFailed = true;
      const reason = err instanceof Error ? err.message : String(err);
      console.log(`${name} ${zh ? "没打开：" : "could not be opened: "}${reason}`);
    }
  }
  return hasFailed ? 1 : 0;
}

async function runMenuBar(isRemoving: boolean, locale: "zh" | "en"): Promise<number> {
  const zh = locale === "zh";
  if (!isRemoving && process.platform === "darwin") {
    console.log(
      zh ? "正在做，通常不到一分钟..." : "Building it, which usually takes less than a minute...",
    );
  }
  const setup = { cli: path.join(PACKAGE_ROOT, "dist", "cli.js"), lang: locale };
  const result = await (isRemoving
    ? removeMenuBar()
    : installMenuBar(path.join(PACKAGE_ROOT, "mac"), setup));
  const say = (inChinese: string, inEnglish: string) => console.log(zh ? inChinese : inEnglish);
  const takeAway = `${planlensCommand()} menubar --remove`;
  switch (result.state) {
    case "installed":
      if (!result.isOpen) {
        say(
          "装好了，但没能打开它。在聚焦搜索里搜 PlanLens，自己点开就行。",
          "It is installed but could not be opened. Search for PlanLens in Spotlight and open it from there.",
        );
        return 1;
      }
      say(
        `装好了。屏幕右上角的 P 就是，点它看各个项目；退出后在聚焦搜索里搜 PlanLens 能再打开。\n不想要了，运行 ${takeAway}`,
        `Done. Click the P at the top right of the screen to see how your projects stand. Once you quit it, search for PlanLens in Spotlight to open it again.\nTo take it away: ${takeAway}`,
      );
      if (result.isVisible === false) {
        say(
          "不过右上角太挤，它被挡住了。关掉几个别的图标，或者接一块没有刘海的屏幕，它就会出来。",
          "There is no room for it up there right now, so your Mac hides it. Quit some of the other icons, or use a screen without a notch.",
        );
      }
      return 0;
    case "removed":
      say("已经拿掉了。各个项目照常开着。", "It is gone. Your projects stay open.");
      return 0;
    case "not-installed":
      say("本来就没装。", "It is not installed.");
      return 0;
    case "not-a-mac":
      say("只有 Mac 上有这个。", "There is one for the Mac only.");
      return 1;
    case "no-compiler":
      say(
        "缺少苹果的命令行工具。先运行 xcode-select --install，装好后再来一次。",
        "Apple's command line tools are missing. Run xcode-select --install first, and then this again.",
      );
      return 1;
    case "failed":
      say(
        `没装上，原来的没动：\n${result.detail}`,
        `It did not work, and nothing was changed:\n${result.detail}`,
      );
      return 1;
  }
}

async function runOpen(params: {
  cwd: string;
  port?: number;
  demo: boolean;
  readonly: boolean;
  noOpen: boolean;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<number> {
  const zh = params.locale === "zh";
  const safeLog = (msg: string) => {
    try {
      console.log(msg);
    } catch {
      // Ignore broken stdout pipe in detached/background runs
    }
  };

  // A second one next to it would only take its place, except where this call asks for something
  // that the one that is open does not show.
  const isAnother = params.demo || params.readonly || params.planPath !== undefined;
  const living = isAnother ? undefined : await findService(params.cwd);
  if (living && isLiving(living)) {
    const url = `http://127.0.0.1:${living.port}/`;
    safeLog(zh ? `PlanLens 在这个项目里已经开着：${url}` : `PlanLens is already open: ${url}`);
    if (living.answer === "busy") {
      safeLog(
        zh
          ? "它现在没有回应。要是网页一直打不开，先把它停掉，再运行一次。"
          : "It does not answer at the moment. If the page does not open, stop it and run this again.",
      );
    }
    if (!params.noOpen) openBrowser(url);
    return 0;
  }

  let shutdownHandler: ((isWanted?: boolean) => void) | null = null;
  const server = await startServer({
    cwd: params.cwd,
    port: params.port ?? DEFAULT_PORT,
    demo: params.demo,
    readonly: params.readonly,
    planPath: params.planPath,
    onReviewSubmitted: (event) => {
      safeLog(`\n${formatTerminalBanner(event)}\n`);
    },
    onActivity: (event) => {
      const line = formatActivityLogLine(event, zh);
      if (line) {
        safeLog(line);
      }
    },
    onSelfDetach: () => {
      shutdownHandler?.();
    },
  });

  const url = `${server.url}/`;
  const tags: string[] = [];
  if (params.demo) tags.push("demo");
  if (params.readonly) tags.push("readonly");
  const suffix = tags.length > 0 ? ` [${tags.join(", ")}]` : "";
  safeLog(zh ? `PlanLens 开着：${url}${suffix}` : `planlens running at ${url}${suffix}`);

  if (!params.noOpen) {
    openBrowser(url);
  }

  await new Promise<void>((resolve) => {
    let shuttingDown = false;
    const shutdown = (isWanted = false) => {
      if (shuttingDown) return;
      shuttingDown = true;
      const toTell = setTimeout(tellToWait(params.locale), CLOSING_LIMIT_MS);
      void server.close({ isWanted }).finally(() => {
        clearTimeout(toTell);
        resolve();
      });
    };
    shutdownHandler = shutdown;
    // Ctrl-C is somebody who has had enough of it. The others come with the end of the computer.
    onEndRequest((signal) => shutdown(signal !== "SIGINT"));
  });

  return 0;
}

function formatRequestBanner(payload: RequestSubmissionEvent): string {
  const { request, promptPath, prompt } = payload;
  const lines = [
    "==================== PLANLENS NEW REQUIREMENT ====================",
    `Request: ${request.id} | Runner: ${request.runnerLabel} (${request.runnerId})${request.model ? ` | Model: ${request.model}` : ""} | At: ${request.createdAt}`,
    `Saved file: ${promptPath}`,
    "",
    prompt.trimEnd(),
    "==================================================================",
  ];
  return lines.join("\n");
}

async function runWait({
  json,
  ...params
}: Omit<Parameters<typeof waitForSubmission>[0], "acceptRequests"> & {
  json: boolean;
}): Promise<number> {
  const result = await waitForSubmission({ ...params, acceptRequests: true });
  if (result.kind === "exit") {
    return result.code;
  }
  if (json) {
    process.stdout.write(`${maskedJson(params.cwd, result.payload, 2)}\n`);
  } else {
    const banner =
      result.kind === "request"
        ? formatRequestBanner(result.payload)
        : formatTerminalBanner(result.payload);
    process.stdout.write(`${maskKnownSecrets(params.cwd, banner)}\n`);
  }
  return 0;
}

async function runNote(params: {
  cwd: string;
  message?: string;
  nodeId?: string;
  port?: number;
  locale: "zh" | "en";
}): Promise<number> {
  const zh = params.locale === "zh";
  const message = params.message?.trim() ?? "";
  if (message.length === 0) {
    const usage = 'planlens note "<message>" [--node <id>] [--port 4310]';
    throw new Error(zh ? `没写内容。用法：${usage}` : `Missing note message. Usage: ${usage}`);
  }

  const { port, answer } = await findService(params.cwd, { port: params.port });
  if (answer === "other" && params.port !== undefined) {
    throw new Error(
      zh
        ? `端口 ${port} 上是另一个项目的 PlanLens。去掉 --port，或者先在这个项目里运行 planlens。`
        : `Port ${port} belongs to a different PlanLens workspace. Leave --port out, or run planlens in this project first.`,
    );
  }
  if (answer === "busy") {
    throw new Error(
      zh
        ? "PlanLens 现在很忙，没有回答。过一会儿再试。"
        : "PlanLens is busy and does not answer. Try again in a moment.",
    );
  }
  if (answer !== "ours") {
    throw new Error(
      zh
        ? "这个项目没有 PlanLens 在运行。先运行 planlens。"
        : "No PlanLens is running for this project. Run planlens first.",
    );
  }

  const body: { message: string; nodeId?: string } = { message };
  if (params.nodeId && params.nodeId.trim().length > 0) {
    body.nodeId = params.nodeId.trim();
  }

  const res = await fetch(`http://127.0.0.1:${port}/api/activity`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(errBody?.error ?? `Failed to post note (HTTP ${res.status})`);
  }

  const about = body.nodeId ? ` [${body.nodeId}]` : "";
  console.log(zh ? `已发到网页${about}：${message}` : `Sent note${about}: ${message}`);
  return 0;
}

/** At most about 15 lines: what is there already, and how to go on. */
function describeBaseline(found: Baseline, zh: boolean): string[] {
  const some = (items: string[]) =>
    items.slice(0, 5).join(zh ? "、" : ", ") + (items.length > 5 ? " …" : "");
  const short = (text: string) => (text.length > 60 ? `${text.slice(0, 59)}…` : text);
  const lines: string[] = [];
  if (found.packages.length > 0) {
    const names = some(found.packages.map((pkg) => pkg.path));
    const count = found.packages.length;
    lines.push(zh ? `子包（${count}）：${names}` : `Packages (${count}): ${names}`);
  }
  if (found.commands.length > 0) {
    lines.push(zh ? "项目里已有的检查命令：" : "Commands the project already has:");
    for (const { command, runs, changesFiles } of found.commands.slice(0, 8)) {
      const warning = changesFiles ? (zh ? "（会改文件）" : " (rewrites files)") : "";
      lines.push(`  ${command}  ->  ${short(runs)}${warning}`);
    }
    const more = found.commands.length - 8;
    if (more > 0) lines.push(zh ? `  另有 ${more} 条` : `  and ${more} more`);
  }
  if (found.ruleFiles.length > 0) {
    lines.push(
      zh
        ? `规则文件（保留原样，由各工具照读）：${some(found.ruleFiles)}`
        : `Rule files (left as they are, each tool reads its own): ${some(found.ruleFiles)}`,
    );
  }
  return lines;
}

/** What `init --from-plan` takes over: the plan somebody named, or else the one it finds. */
function findPlanToTake(cwd: string, zh: boolean, planPath?: string): MarkdownPlan | undefined {
  if (!planPath) return findMarkdownPlan(cwd);
  const file = path.relative(cwd, planPath);
  if (!existsSync(planPath)) {
    throw new Error(zh ? `没有这个文件：${file}` : `No such file: ${file}`);
  }
  return file.endsWith(".json")
    ? { path: file, open: loadBlueprintFromDisk(cwd, file), finishedTasks: 0 }
    : readMarkdownPlan(cwd, file);
}

async function runInit(params: {
  cwd: string;
  skillRequested: boolean;
  skillDir?: string;
  fromPlan: boolean;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<number> {
  const { cwd, fromPlan } = params;
  const zh = params.locale === "zh";
  const say = (chinese: string, english: string) => console.log(zh ? chinese : english);
  const planlensDir = path.join(cwd, ".planlens");
  const isNew = !existsSync(path.join(planlensDir, "blueprint.json"));
  const before = loadBlueprintFromDisk(cwd);
  const count = before.nodes.length;
  const named = fromPlan ? params.planPath : undefined;
  const found = count > 0 ? undefined : findPlanToTake(cwd, zh, named);
  const hasOpenTasks = found !== undefined && found.open.nodes.length > 0;
  const taken = fromPlan && hasOpenTasks ? found.open : undefined;

  const isOld = !isNew && !taken;
  const { baseRef: start } = taken ?? before;
  const isUnpinned = !start || start === "HEAD";
  // An old plan without a start was compared with where its branch began: keep that work in sight.
  const branchedAt = isOld && !start ? await getBranchMergeBase(cwd) : undefined;
  // Any other plan begins now: what was done before is no part of it.
  const head = async () => (await getHeadSha(cwd).catch(() => "")) || "HEAD";
  const baseRef = isUnpinned ? (branchedAt ?? (await head())) : start;
  const isNewlyPinned = isOld && isUnpinned && baseRef !== "HEAD";
  if (isNew || taken || isNewlyPinned) {
    updateBlueprintFile(
      cwd,
      (current) => {
        if (!taken) return { ...current, baseRef };
        // The page may have added a milestone meanwhile.
        if (withoutStarter(current).nodes.length > 0) return current;
        return { ...current, ...taken, source: "blueprint-json", baseRef };
      },
      { ...before, source: "blueprint-json", createdAt: new Date().toISOString() },
    );
  }
  markProject(cwd);

  const shortRef = baseRef.slice(0, 7);
  const from = baseRef === "HEAD" ? "" : zh ? `，起点 ${shortRef}` : `, starting at ${shortRef}`;
  if (taken && found) {
    const n = taken.nodes.length;
    const left = found.finishedTasks;
    say(
      `已按 ${found.path} 写好计划：${n} 个里程碑${from}。${left > 0 ? `已经勾完的 ${left} 个任务没有放进来。` : ""}`,
      `Wrote a plan from ${found.path}: ${n} milestone(s)${from}.${left > 0 ? ` Left out ${left} finished task(s).` : ""}`,
    );
  } else if (isNew) {
    say(
      `已创建 .planlens/blueprint.json（里程碑 ${count} 个${from}）。`,
      `Created .planlens/blueprint.json (${count} milestone(s)${from}).`,
    );
  } else if (isNewlyPinned) {
    say(`计划的起点定在了 ${shortRef}。`, `The plan now starts at ${shortRef}.`);
  } else {
    say(
      `.planlens/blueprint.json 已经有了（里程碑 ${count} 个），没有改动。`,
      `.planlens/blueprint.json already exists (${count} milestone(s)); leaving it untouched.`,
    );
  }
  if (keepRecordsPrivate(cwd)) {
    say(
      ".planlens/ 里的记录只留在这台电脑上，不会被提交。",
      "What is kept in .planlens/ stays on this computer, out of commits.",
    );
  }
  if (baseRef === "HEAD" && sharedFolder(cwd)) {
    say(
      "还没有提交过，所以没有起点。提交一次后，再运行一次 planlens init。",
      'Nothing is committed yet, so there is no starting point. Commit once, then run "planlens init" again.',
    );
  } else if (baseRef === "HEAD") {
    say(
      "这里没有 git，看不出代码改没改，也就不知道做好的东西还对不对得上。要补上：运行 git init，提交一次，再运行一次 planlens init。",
      'There is no git here, so nobody can tell whether the code changed and finished work still fits it. To get that, run "git init", commit once, then run "planlens init" again.',
    );
  }

  for (const line of describeBaseline(await readBaseline(cwd), zh)) console.log(line);

  if (params.skillRequested) {
    const targetDir =
      params.skillDir !== undefined ? path.resolve(cwd, params.skillDir) : planlensDir;
    mkdirSync(targetDir, { recursive: true });
    // SKILL.md sends its readers to BLUEPRINT.md, so the two always travel together.
    for (const name of ["SKILL.md", "BLUEPRINT.md"]) {
      const target = path.join(targetDir, name);
      copyFileSync(path.join(PACKAGE_ROOT, "templates", name), target);
      const shown = path.relative(cwd, target) || target;
      say(`已复制 ${name} 到 ${shown}`, `Copied ${name} to ${shown}`);
    }
  }

  if (fromPlan && count === 0 && !taken) {
    if (found) {
      say(
        `${found.path} 里的任务都勾完了，没有要接着做的。`,
        `Every task in ${found.path} is ticked off, so there is nothing to take over.`,
      );
    } else {
      say(
        "没有找到 Markdown 计划。可以用 --plan <文件> 指定一份。",
        "No plan in Markdown found. Name one with --plan <file>.",
      );
    }
  } else if (hasOpenTasks && !taken) {
    const n = found.open.nodes.length;
    say(
      `找到 Markdown 计划 ${found.path}（${n} 个任务），没有自动采用。要接着做它，运行 planlens init --from-plan。`,
      `Found the plan ${found.path} (${n} task(s)) in Markdown. It is not used by itself; to go on with it, run "planlens init --from-plan".`,
    );
  }
  if (count === 0) {
    say(
      "想看清这个项目已经有哪些功能：在网页上点“让 AI 画出已有功能”，或者让 AI 运行 planlens map。",
      'To see what this project already does: click "Have an AI map what is built" on the page, or have an AI run "planlens map".',
    );
  }
  say("下一步：运行 planlens 打开网页。", 'Next: run "planlens" to open the page.');
  return 0;
}

interface VerifyCall {
  cwd: string;
  typedIn: string;
  /** Milestones and examples. */
  names: string[];
  cmd?: string;
  allChanged: boolean;
  force: boolean;
  planPath?: string;
  locale: "zh" | "en";
}

/** Commands, each with the milestones it stands for, and examples. */
interface VerifyPlan {
  checks: Array<{ cmd: string; nodeIds: Array<string | null> }>;
  items: ExampleItem[];
  blueprint?: Blueprint;
}

async function planTypedCheck(
  { cwd, typedIn, names, allChanged, planPath, locale }: VerifyCall,
  typed: string,
): Promise<VerifyPlan> {
  const [nodeId, ...more] = names;
  if (more.length > 0) {
    throw new Error(
      locale === "zh"
        ? "用 --cmd 时最多写一个里程碑。"
        : "Name one milestone at most when you pass --cmd.",
    );
  }
  const blueprint = loadStrictBlueprint(cwd, planPath);
  // A milestone's own command is written for the project folder, any other for the current one.
  const cmd = blueprint.nodes.some((node) => node.verifyCmd?.trim() === typed)
    ? typed
    : commandFromProjectRoot(typed, typedIn, cwd);
  if (!allChanged || nodeId) {
    const named = resolveTargetNodeIds(blueprint, cmd, nodeId);
    const nodeIds = await leaveOutNotStarted(cwd, named, planPath);
    return { checks: [{ cmd, nodeIds }], items: [], blueprint };
  }
  return { checks: [{ cmd, nodeIds: await listChanged(cwd, planPath) }], items: [], blueprint };
}

/** A milestone stands for its own check and the examples made for it. */
function planNamed({ cwd, names, planPath, locale }: VerifyCall): VerifyPlan {
  const zh = locale === "zh";
  const { examples } = loadExamples(cwd);
  const nodes: BlueprintNode[] = [];
  const items: ExampleItem[] = [];
  let blueprint: Blueprint | undefined;
  for (const name of names.map((item) => item.trim())) {
    const example = findExample(examples, name);
    if (example) {
      items.push(...listWordings(example));
      continue;
    }
    // Without a plan there can still be examples, so a wrong label has nothing to do with it.
    if (!/^ex-\d/i.test(name)) blueprint ??= loadStrictBlueprint(cwd, planPath);
    const node = blueprint?.nodes.find(({ id }) => id === name);
    if (!node) {
      throw new Error(
        zh ? `没有这个里程碑或例子："${name}"。` : `Unknown milestone or example "${name}".`,
      );
    }
    const made = examples.filter(
      ({ current: { about }, isRetired }) =>
        // An id can be given to another milestone later, so the title has to fit as well.
        !isRetired && about?.nodeId === node.id && about.title === node.title,
    );
    if (!node.verifyCmd?.trim() && made.length === 0) {
      throw new Error(
        zh
          ? `里程碑 "${name}" 没有自己的检查，也没有为它写的例子。用 --cmd "<命令>" 指定要跑什么。`
          : `Milestone "${name}" has no verifyCmd and no example. Pass --cmd "<command>" to verify it.`,
      );
    }
    nodes.push(node);
    items.push(...made.flatMap(listWordings));
  }
  return { checks: groupByCommand(nodes), items: withoutRepeats(items), blueprint };
}

/** Whatever may run by itself and has no result for the code as it is now. */
async function planDue({ cwd, planPath }: VerifyCall): Promise<VerifyPlan> {
  const snapshot = await loadWorkspaceSnapshot(cwd, { planPath });
  const code = mayRunExamples(cwd) ? await readCode(cwd) : undefined;
  // One that failed because its work is on another branch would be no news to whoever asked.
  const due = listDueChecks(snapshot).filter(({ checks }) => checks.level !== "elsewhere");
  return {
    checks: groupByCommand(due),
    items: await listDueExamples(cwd, code, { isAsked: true }),
    blueprint: loadBlueprintFromDisk(cwd, planPath),
  };
}

const verifyStarts = (name: string, locale: "zh" | "en"): void => {
  // A command may come from a file that someone else wrote.
  const shown = quoteMemoryText(name, 500, "…");
  process.stderr.write(`planlens: ${locale === "zh" ? "运行" : "running"} ${shown}\n`);
};

/** Runs one command and tells what came out. Undefined when it was stopped. */
async function runCheck(
  { cwd, names, cmd: typed, planPath, locale }: VerifyCall,
  { cmd, nodeIds }: VerifyPlan["checks"][number],
  { blueprint, signal }: { blueprint?: Blueprint; signal: AbortSignal },
): Promise<number | undefined> {
  verifyStarts(maskKnownSecrets(cwd, cmd), locale);
  const { runs } = await runVerification({
    cwd,
    cmd,
    nodeIds,
    evidencePath: path.join(cwd, ".planlens", "evidence.json"),
    gitHead: (await getHeadSha(cwd).catch(() => "")) || undefined,
    blueprint,
    planPath,
    signal,
  });
  const first = runs[0];
  if (!first) return undefined;
  const { exitCode, outputTail: output } = first;
  // Whose check a typed command is has to be worked out, unless somebody said so.
  for (const nodeId of typed ? [names[0]] : nodeIds) {
    await followUp({ cwd, cmd, exitCode, output, nodeId: nodeId ?? undefined, locale });
  }
  const targets = runs.map((run) => run.nodeId ?? "project").join(", ");
  const verdict = exitCode === 0 ? "PASS" : "FAIL";
  console.log(`[${verdict}] exit=${exitCode} duration=${first.durationMs}ms targets=[${targets}]`);
  if (exitCode !== 0 && output.trim().length > 0) console.error(output.trim());
  const misses = readMisses(cwd);
  const lacking = nodeIds.map((id) => misses[guardKeyOf(id ?? "")]?.names).find(Boolean);
  // Without a name everything ran, and one sentence at the end tells it for all.
  if (exitCode !== 0 && lacking && names.length > 0) {
    console.error(describeLack(lacking, locale === "zh"));
  }
  return exitCode;
}

/** Why an example that did not pass is no failure of the code that is checked out here. */
function describeExcuse(view: ExampleView, isNamed: boolean, locale: "zh" | "en"): string {
  // One that another branch brought may be about code that is not here yet.
  if (!view.counts && !isNamed) return describeOrigin(view, locale);
  if (!waitsForChoice(view)) return "";
  return locale === "zh"
    ? "负责人要过新写法，新写法能过，等负责人在网页上选。"
    : "The owner asked for the new wording, which passes, and has to choose it on the page.";
}

/** The end of an output, where a failure says what it was. */
const lastLines = (text: string): string[] =>
  withoutStack(text)
    .split("\n")
    .filter((line) => line.trim() !== "")
    .slice(-10);

/** The same advice as in the brief, with a command that can be run as it is. */
const whatToDo = (view: ExampleView, cwd: string, locale: "zh" | "en"): string[] => {
  const advice = describeAdvice(view, locale);
  const runnable = (command: string) => projectCommand(command, cwd, locale);
  return advice ? [`  ${advice.replace(/(?<=`)example set [^`]*/, runnable)}`] : [];
};

/** Tells what came of the wordings of one example, and whether the code fails it. */
async function reportExample(
  { cwd, names, planPath, locale }: VerifyCall,
  results: ExampleResult[],
): Promise<boolean> {
  const isFailure = (result: ExampleResult) => verdictOf(result) === "FAIL";
  const { example } = results[0]!;
  const { views } = results.some(isFailure)
    ? await loadExampleViews(cwd, { locale, planPath })
    : { views: [] };
  const view = views.find(({ exampleId }) => exampleId === example.exampleId);
  const isNamed = names.some((name) => findExample([example], name));
  const excuse = view ? describeExcuse(view, isNamed, locale) : "";
  for (const result of results) {
    const failed = isFailure(result) && !excuse;
    const errors = failed && result.run?.crash ? lastLines(result.run.output) : [];
    const lines = describeResult(result, locale, isFailure(result) && excuse ? excuse : undefined);
    const more = [
      ...errors.map((line) => `  | ${line}`),
      ...(failed && view ? whatToDo(view, cwd, locale) : []),
    ];
    console.log(maskKnownSecrets(cwd, [...lines, ...more].join("\n")));
  }
  return results.some(isFailure) && !excuse;
}

/**
 * Tells what did not run just now: what fails for this code all the same, and what only runs when
 * somebody asks for it by name. `done` holds the ids of what was told already.
 */
async function reportRest(
  { cwd, planPath, locale }: VerifyCall,
  done: Set<string | null>,
): Promise<boolean> {
  const zh = locale === "zh";
  const snapshot = await loadWorkspaceSnapshot(cwd, { planPath, locale });
  const { nodes, examples = [], git } = snapshot;
  const untold = nodes.filter(({ id, checks }) => !done.has(id) && checks.level !== "elsewhere");
  const failing = untold.filter(failsOwnCheck);
  const guards = examples.filter(({ exampleId, counts }) => counts && !done.has(exampleId));
  const cannotRun = ({ isConfirmed, state, lacks }: ExampleView) =>
    isConfirmed && state === "cannot-run" && !lacks;
  // What holds a secret by now, or never ran, has to be put right first. The code is not to blame.
  const isSkipped = (view: ExampleView) =>
    view.whyNot === "holds-secret" || (cannotRun(view) && !view.result);
  const isStuck = (view: ExampleView) => cannotRun(view) && !isSkipped(view);
  const setup = describeSetup({ nodes, examples: guards }, locale);
  const broken = guards.filter((view) => (view.isBroken || isStuck(view)) && !waitsForChoice(view));
  const tell = (verdict: string, view: ExampleView): string[] => {
    const why = whyNotPassed(view);
    return [
      `[${verdict}] ${safeId(view.label)} ${quoteMemoryText(view.title)}`,
      ...(why ? [`  ${why}`] : []),
      ...whatToDo(view, cwd, locale),
    ];
  };
  const failures = [
    ...failing.flatMap(({ id, latestEvidence }) => [
      `[FAIL] exit=${latestEvidence!.exitCode} targets=[${id}] ${quoteMemoryText(latestEvidence!.cmd)}`,
      ...lastLines(latestEvidence!.outputTail).map((line) => `  | ${line}`),
    ]),
    ...broken.flatMap((view) => tell("FAIL", view)),
  ];
  const unasked = [
    ...untold.filter(({ waitsToBeRun }) => waitsToBeRun).map(({ id }) => id),
    ...guards
      .filter(
        ({ isConfirmed, runsByItself, state, isEarlier }) =>
          isConfirmed && !runsByItself && (state === "changed" || state === "not-run" || isEarlier),
      )
      .map(({ label }) => label),
  ];
  const isIdle = done.size === 0;
  const nothingToRun = zh
    ? "没有要跑的：能自动跑的检查和例子，都用现在这份代码跑过，没有没过的。"
    : "Nothing to run: every check and example that may run by itself ran on the code as it is, and none failed.";
  const nothingElse = zh
    ? "除了下面这些，没有要跑的，也没有没过的。"
    : "Apart from what follows there is nothing to run, and nothing failed.";
  const texts = git.isGitRepo
    ? {
        failed: zh
          ? "这些用现在这份代码跑过，没过："
          : "These ran on the code as it is now and failed:",
        idle: unasked.length > 0 ? nothingElse : nothingToRun,
      }
    : {
        failed: zh ? "这些上次跑没过：" : "These failed when they last ran:",
        idle: zh
          ? "上次跑的没有没过的。这里没有 git，看不出代码后来改没改，要重跑就写上编号。"
          : "Nothing failed when it last ran. Without git nobody can tell whether the code changed since: name what to run again.",
      };
  const isAllDone = isIdle && !setup;
  const lines = failures.length > 0 ? [texts.failed, ...failures] : isAllDone ? [texts.idle] : [];
  if (setup) lines.push(setup);
  // What was said about the code only goes for what git can read of it.
  const gap = describeGap(snapshot, locale);
  if (gap) lines.push(gap);
  lines.push(...guards.filter(isSkipped).flatMap((view) => tell("SKIP", view)));
  if (unasked.length > 0) {
    const command = projectCommand(`verify ${unasked.map(safeId).join(" ")}`, cwd, locale);
    lines.push(
      zh
        ? `这些不会自动跑，还没用现在这份代码跑过。要跑就运行 \`${command}\``
        : `These do not run by themselves and have no result for the code as it is. To run them: \`${command}\``,
    );
  }
  if (lines.length > 0) console.log(maskKnownSecrets(cwd, lines.join("\n")));
  return failures.length > 0;
}

async function runVerify(call: VerifyCall): Promise<number> {
  const { cwd, names, force, locale } = call;
  const zh = locale === "zh";
  const typed = call.cmd?.trim();
  const { checks, items, blueprint } = typed
    ? await planTypedCheck(call, typed)
    : names.length > 0
      ? planNamed(call)
      : await planDue(call);
  const isEverything = !typed && names.length === 0;
  if (checks.length + items.length === 0) return (await reportRest(call, new Set())) ? 1 : 0;

  const open: VerifyPlan["checks"] = [];
  for (const check of checks) {
    const { runs } = loadEvidenceFromDisk(cwd);
    const reused = force ? null : await findReusableRuns({ root: cwd, ...check, runs });
    if (!reused) {
      open.push(check);
      continue;
    }
    const targets = reused.map((run) => run.nodeId ?? "project").join(", ");
    console.log(
      `[PASS] exit=0 targets=[${targets}] (reused: no code changed since ${reused[0]?.finishedAt}; --force runs it again)`,
    );
  }
  if (open.length + items.length === 0 && !isEverything) return 0;

  const ending = new AbortController();
  // The command has a process group of its own, which Ctrl-C does not reach.
  onEndRequest(() => ending.abort());
  let exitCode = 0;
  const unready = new Set<string>();
  const isDone = await withCheckTurn(
    cwd,
    "foreground",
    async (signal) => {
      for (const check of open) {
        const result = await runCheck(call, check, { blueprint, signal });
        if (result === undefined) return false;
        exitCode ||= result;
      }
      const waiting: ExampleResult[] = [];
      let count = 0;
      const isUnready = ({ run }: ExampleResult) => run?.trouble?.kind === "not-set-up";
      const results = await runExamples(cwd, items, {
        isAsked: true,
        isAgentWaiting: true,
        stop: signal,
        onWait: tellToWait(locale),
        onStart: ({ example, version }) =>
          verifyStarts(maskKnownSecrets(cwd, `${example.label} ${version.title}`), locale),
        onEnd: async (result) => {
          count += 1;
          // One sentence at the end tells it for all of them.
          if (isEverything && isUnready(result)) unready.add(result.example.exampleId);
          else if (result.run) waiting.push(result);
          // A new wording comes right after the present one, and what the two mean depends on both.
          if (items[count]?.example === result.example || waiting.length === 0) return;
          if (await reportExample(call, waiting.splice(0))) exitCode ||= 1;
        },
      });
      return results.every(({ run }) => run !== undefined);
    },
    { signal: ending.signal, locale },
  );
  if (!isDone) {
    console.error(
      zh
        ? "planlens: 没跑完就停了，没有记录结果。"
        : "planlens: stopped before it finished, so no result was recorded.",
    );
    return INTERRUPTED_EXIT_CODE;
  }
  if (isEverything) {
    const done = [
      ...checks.flatMap(({ nodeIds }) => nodeIds),
      ...items.map(({ example }) => example.exampleId).filter((id) => !unready.has(id)),
    ];
    if (await reportRest(call, new Set(done))) exitCode ||= 1;
  }
  // Only a single command has an exit code of its own.
  return typed ? exitCode : Math.min(exitCode, 1);
}

async function runStatus(params: {
  cwd: string;
  json: boolean;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<number> {
  const { locale, planPath } = params;
  const snapshot = await loadWorkspaceSnapshot(params.cwd, { planPath, locale });

  if (params.json) {
    console.log(maskedJson(params.cwd, snapshot, 2));
  } else {
    console.log(maskKnownSecrets(params.cwd, formatStatusReport(snapshot, locale)));
    const isBare = snapshot.nodes.length === 0;
    const text = isBare && (await tellPlanElsewhere(params.cwd, locale, { command: "status" }));
    if (text) console.log(`\n${maskKnownSecrets(params.cwd, text)}`);
  }

  return needsRepair(snapshot) ? 2 : 0;
}

/** For output an AI may read. Strings are masked before encoding, so the JSON stays valid. */
function maskedJson(cwd: string, value: unknown, indent?: number): string {
  return JSON.stringify(maskKnownSecretsDeep(cwd, value), null, indent);
}

/** Whatever runs is stopped sooner than that, unless it is a step that has to finish. */
const CLOSING_LIMIT_MS = 2_500;
/** Right after the computer was started, everything takes its time. */
const UP_LIMIT_MS = 60_000;
/** Longer than this no agent waits to tell the page something. */
const HOOK_LIMIT_MS = 400;

/** Tells the page, if one is open and has a moment. `check` is about one that runs by itself. */
async function postActivityBestEffort(params: {
  cwd: string;
  port?: number;
  message: string;
  nodeId?: string;
  check?: { exitCode?: number; durationMs?: number } | "starts";
}): Promise<void> {
  const { cwd, message, nodeId, check } = params;
  const { port, answer } = await findService(cwd, { port: params.port, limitMs: HOOK_LIMIT_MS });
  if (answer !== "ours") return;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HOOK_LIMIT_MS);
  timer.unref?.();
  try {
    await fetch(`http://127.0.0.1:${port}/api/activity`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: maskKnownSecrets(cwd, message), nodeId, check }),
      signal: controller.signal,
    });
  } catch {
    // Non-fatal: workbench may not be running
  } finally {
    clearTimeout(timer);
  }
}

/** Hosts always close stdin, so only a caller that forgot to waits this long. */
async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return "";
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const timer = setTimeout(done, 2_000);
    timer.unref?.();
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", done);
    process.stdin.on("error", done);
  });
}

async function waitForSubmission(params: {
  cwd: string;
  /** Only when the call names one. */
  port?: number;
  planPath?: string;
  noOpen: boolean;
  timeoutSec: number;
  acceptRequests?: boolean;
  locale: "zh" | "en";
}): Promise<
  | { kind: "received"; payload: ReviewSubmissionEvent }
  | { kind: "request"; payload: RequestSubmissionEvent }
  | { kind: "exit"; code: number }
> {
  const { cwd, port, timeoutSec, locale } = params;
  const say = (zh: string, en: string) =>
    process.stderr.write(`[planlens] ${locale === "zh" ? zh : en}\n`);
  const deadline = timeoutSec > 0 ? Date.now() + timeoutSec * 1_000 : Number.POSITIVE_INFINITY;
  const look = async () => {
    const own = await findService(cwd);
    return isLiving(own) || port === undefined ? own : findService(cwd, { port });
  };
  let found = await look();
  if (found.answer === "busy") say("PlanLens 在忙，等它回答…", "PlanLens is busy, waiting for it…");
  while (found.answer === "busy") {
    if (Date.now() > deadline) return { kind: "exit", code: 124 };
    await delay(500);
    found = await look();
  }

  let ownedServer: PlanlensServer | null = null;
  let targetPort = found.port;
  if (found.answer === "ours") {
    const url = `http://127.0.0.1:${targetPort}/`;
    say(
      `已接到 ${url}，等负责人在网页上确认…`,
      `Attached to ${url} — waiting for the owner to confirm on the page...`,
    );
  } else {
    ownedServer = await startServer({
      cwd,
      port: port ?? DEFAULT_PORT,
      planPath: params.planPath,
    });
    targetPort = ownedServer.port;
    const url = `${ownedServer.url}/`;
    say(
      `已打开 ${url}，等负责人在网页上确认…`,
      `Opened ${url} — waiting for the owner to confirm on the page...`,
    );
    if (!params.noOpen) openBrowser(url);
  }

  try {
    return await new Promise((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;
      let req: http.ClientRequest | null = null;

      const finish = (
        result:
          | { kind: "received"; payload: ReviewSubmissionEvent }
          | { kind: "request"; payload: RequestSubmissionEvent }
          | { kind: "exit"; code: number },
      ) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        req?.destroy();
        resolve(result);
      };

      const onSignal = () => {
        say("不等了。", "Wait interrupted.");
        finish({ kind: "exit", code: 130 });
      };

      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);

      if (timeoutSec > 0) {
        timer = setTimeout(
          () => {
            say(
              `等了 ${timeoutSec} 秒，负责人还没有确认。`,
              `Timed out after ${timeoutSec}s waiting for the owner to confirm.`,
            );
            finish({ kind: "exit", code: 124 });
          },
          Math.max(0, deadline - Date.now()),
        );
      }

      req = http.get(
        {
          hostname: "127.0.0.1",
          port: targetPort,
          path: "/api/events?client=terminal",
          headers: {
            Host: `127.0.0.1:${targetPort}`,
            Accept: "text/event-stream",
          },
        },
        (res) => {
          if ((res.statusCode ?? 0) !== 200) {
            say(
              `没接上：HTTP ${res.statusCode ?? 0}`,
              `Could not attach: HTTP ${res.statusCode ?? 0}`,
            );
            res.resume();
            finish({ kind: "exit", code: 1 });
            return;
          }

          let buffer = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buffer += chunk;
            while (true) {
              const splitIdx = buffer.indexOf("\n\n");
              if (splitIdx === -1) break;
              const rawFrame = buffer.slice(0, splitIdx);
              buffer = buffer.slice(splitIdx + 2);

              let eventName = "message";
              const dataLines: string[] = [];
              for (const line of rawFrame.split(/\r?\n/)) {
                if (line.startsWith(":") || line.length === 0) continue;
                if (line.startsWith("event:")) {
                  eventName = line.slice("event:".length).trim();
                } else if (line.startsWith("data:")) {
                  dataLines.push(line.slice("data:".length).trimStart());
                }
              }

              if (eventName === "review-submitted" && dataLines.length > 0) {
                try {
                  const payload = JSON.parse(dataLines.join("\n")) as ReviewSubmissionEvent;
                  finish({ kind: "received", payload });
                  return;
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  say(`读不懂收到的反馈：${msg}`, `Cannot read the feedback: ${msg}`);
                  finish({ kind: "exit", code: 1 });
                  return;
                }
              }

              if (
                params.acceptRequests &&
                eventName === "request-submitted" &&
                dataLines.length > 0
              ) {
                try {
                  const payload = JSON.parse(dataLines.join("\n")) as RequestSubmissionEvent;
                  finish({ kind: "request", payload });
                  return;
                } catch (err: unknown) {
                  const msg = err instanceof Error ? err.message : String(err);
                  say(`读不懂收到的需求：${msg}`, `Cannot read the request: ${msg}`);
                  finish({ kind: "exit", code: 1 });
                  return;
                }
              }
            }
          });

          res.on("end", () => {
            if (!settled) {
              say(
                "PlanLens 关了，负责人还没有确认。",
                "PlanLens was closed before the owner confirmed.",
              );
              finish({ kind: "exit", code: 1 });
            }
          });
        },
      );

      req.on("error", (err) => {
        if (!settled) {
          say(`连接断了：${err.message}`, `The connection broke: ${err.message}`);
          finish({ kind: "exit", code: 1 });
        }
      });
    });
  } finally {
    if (ownedServer) {
      await ownedServer.close();
    }
  }
}

/** After a check that ran through the command line, where no hook can tell the agent what it dropped. */
async function followUp(params: {
  cwd: string;
  cmd: string;
  exitCode: number;
  output: string;
  nodeId?: string;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<void> {
  const { cwd, locale } = params;
  const known = new Set(listUnconfirmed(cwd).map((event) => event.id));
  await followUpCheck({ ...params, root: cwd });
  const found = listUnconfirmed(cwd).filter((event) => !known.has(event.id));
  // Last, so that it survives when the output is shortened with `tail`.
  const text = droppedText(found, cwd, locale);
  if (text) process.stderr.write(`${maskKnownSecrets(cwd, text)}\n`);
}

const PLAIN_ARG_RE = /^[\w@%+=:,./-]+$/;

async function runRunWrapper(params: {
  cwd: string;
  typedIn: string;
  commandParts: string[];
  nodeId?: string;
  allChanged: boolean;
  port?: number;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<number> {
  if (params.commandParts.length === 0) {
    throw new Error(
      'Missing command after "--". Usage: planlens run [--node <id>] [--all-changed] -- <cmd...>',
    );
  }
  const { commandParts } = params;
  const typed =
    commandParts.length === 1
      ? commandParts[0]!
      : // The shell already took the quotes away; without them an argument could read as a command.
        commandParts.map((part) => (PLAIN_ARG_RE.test(part) ? part : quoteArg(part))).join(" ");
  const cmdString = commandFromProjectRoot(typed, params.typedIn, params.cwd);
  interruptChecks(params.cwd);
  await postActivityBestEffort({
    cwd: params.cwd,
    port: params.port,
    nodeId: params.nodeId,
    message: `run start: ${cmdString}`,
  });

  // A broken blueprint must not keep the command from running.
  const watch = async () =>
    watchCode(params.cwd, loadBlueprintFromDisk(params.cwd, params.planPath));
  const readCode = await watch().catch(() => undefined);
  const startMs = Date.now();
  let outputTail = "";
  const appendTail = (chunk: Buffer) => {
    outputTail += chunk.toString("utf8");
    if (outputTail.length > 32_768) outputTail = outputTail.slice(-32_768);
  };

  const exitCode = await new Promise<number>((resolve) => {
    const child =
      params.commandParts.length === 1
        ? spawn(params.commandParts[0]!, {
            cwd: params.typedIn,
            shell: true,
            stdio: ["inherit", "pipe", "pipe"],
          })
        : spawn(params.commandParts[0]!, params.commandParts.slice(1), {
            cwd: params.typedIn,
            shell: false,
            stdio: ["inherit", "pipe", "pipe"],
          });
    child.stdout?.on("data", (chunk: Buffer) => {
      process.stdout.write(chunk);
      appendTail(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      process.stderr.write(chunk);
      appendTail(chunk);
    });
    child.on("error", (err) => {
      process.stderr.write(`${err.message}\n`);
      resolve(1);
    });
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });

  const durationMs = Math.max(0, Date.now() - startMs);
  const runs = await appendEvidenceRecord({
    cwd: params.cwd,
    cmd: cmdString,
    exitCode,
    durationMs,
    outputTail,
    nodeId: params.nodeId,
    allChanged: params.allChanged,
    planPath: params.planPath,
    code: await readCode?.(),
  });
  const targetLabel = runs.map((r) => r.nodeId ?? "project").join(", ");
  await postActivityBestEffort({
    cwd: params.cwd,
    port: params.port,
    nodeId: runs.length === 1 ? runs[0]?.nodeId : undefined,
    message: `run exit=${exitCode} (${durationMs}ms) [${targetLabel}]: ${cmdString}`,
  });
  await followUp({ ...params, cmd: cmdString, exitCode, output: outputTail });
  return exitCode;
}

const HOOK_TARGETS: readonly HookTarget[] = ["auto", "all", ...TERMINALS];

function parseHookTarget(raw?: string): HookTarget {
  const val = (raw ?? "auto").trim().toLowerCase();
  const target = HOOK_TARGETS.find((name) => name === val);
  if (target) return target;
  throw new Error(`Invalid --target value: "${raw}". Expected ${HOOK_TARGETS.join("|")}.`);
}

/**
 * Prints what a hook tells the agent. A broken hook must never break the session it runs in, so
 * every failure means "nothing to say".
 */
async function printHookAnswer(
  target: HookTarget,
  work: () => Promise<{ root: string; answer: Record<string, unknown> | null } | null>,
): Promise<void> {
  let output: string | undefined;
  try {
    const result = await work();
    if (result?.answer) output = maskedJson(result.root, result.answer);
  } catch {
    // Falls through to "nothing to say".
  }
  // Antigravity expects JSON every time.
  if (output ?? target === "antigravity") process.stdout.write(`${output ?? "{}"}\n`);
}

/** On its own, so that the hook can answer at once and the checks outlive the agent. */
function startQueuedChecks(
  root: string,
  { planPath, locale }: { planPath?: string; locale: "zh" | "en" },
): void {
  const args = ["hook", "checks", "--project", root, "--lang", locale];
  if (planPath) args.push("--plan", path.resolve(root, planPath));
  const child = spawn(process.execPath, [process.argv[1] ?? "", ...args], {
    cwd: root,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.on("error", () => undefined);
  child.unref();
}

async function runHook(params: {
  project?: string;
  typedIn: string;
  subcommand?: string;
  extraArgs: string[];
  port?: number;
  planPath?: string;
  printOnly: boolean;
  scope: HookScope;
  commandPrefix?: string;
  target: HookTarget;
  locale: "zh" | "en";
}): Promise<number> {
  const locate = (payload: Record<string, unknown> | null) => {
    const reported = payload?.cwd;
    const cwd = typeof reported === "string" && existsSync(reported) ? reported : params.typedIn;
    const session = params.project
      ? { root: params.project, known: true, ownsCode: true, home: params.project }
      : resolveSessionProject(cwd, listOpenedFolders(payload));
    return { ...session, cwd };
  };
  const toHookCall = (
    { root, home }: Pick<HookCall, "root" | "home">,
    payload: Record<string, unknown>,
  ): HookCall => ({
    root,
    home,
    terminal:
      params.target === "auto" || params.target === "all" ? guessTerminal(payload) : params.target,
    payload,
    locale: params.locale,
    planPath: params.planPath,
  });

  switch (params.subcommand) {
    case "post-tool": {
      const payload = parseHookPayload(await readStdinText());
      await printHookAnswer(params.target, async () => {
        if (!payload) return null;
        const { root, home, cwd, known, ownsCode } = locate(payload);
        // Installed for the whole computer, it also runs in projects that never use PlanLens.
        if (!known && params.scope === "global") return null;
        const activity = extractToolActivity(payload, root, cwd, () =>
          listVerifyCommands(root, params.planPath),
        );
        const call = toHookCall({ root, home }, payload);
        if (known) interruptChecks(root);
        let passedNodeId: string | undefined;
        const report = (message: string) =>
          postActivityBestEffort({ cwd: root, port: params.port, message });

        if (activity?.kind === "verify" && ownsCode && isFirstReport(call)) {
          const { cmd, exitCode, isOnlySeen, outputTail } = activity;
          await appendEvidenceRecord({
            cwd: root,
            cmd,
            exitCode,
            isOnlySeen,
            durationMs: 0,
            outputTail,
            planPath: params.planPath,
          });
          const owner = await followUpCheck({
            root,
            cmd,
            exitCode,
            output: outputTail,
            planPath: params.planPath,
            locale: params.locale,
          });
          if (exitCode === 0) passedNodeId = owner;
          await report(`verify (hook) exit=${exitCode}: ${cmd}`);
        } else if (activity?.kind === "edit" && isFirstReport(call)) {
          await report(`edit: ${activity.filePaths.join(", ")}`);
        } else if (activity?.kind === "notify") {
          await report(activity.message);
        }
        if (activity?.kind === "shell" && activity.ranAs && ownsCode) {
          // Its result was not readable, but the check may now run in the background.
          noteDeclaredCommands(root, activity.ranAs, listVerifyCommands(root, params.planPath));
        }
        const editedFiles = activity?.kind === "edit" ? activity.filePaths : [];
        const command = activity && "cmd" in activity ? activity.cmd : "";
        return {
          root,
          answer: known ? await answerToolHook(call, editedFiles, { passedNodeId, command }) : null,
        };
      });
      return 0;
    }
    case "notify": {
      const rawArg = params.extraArgs[params.extraArgs.length - 1] ?? "";
      const raw = rawArg.trim().length > 0 ? rawArg : await readStdinText();
      const payload = parseHookPayload(raw);
      const { root, cwd } = locate(payload);
      const activity = payload ? extractToolActivity(payload, root, cwd) : null;
      const message =
        activity && activity.kind === "notify"
          ? activity.message
          : raw.trim().length > 0
            ? raw.trim().slice(0, 140)
            : params.locale === "zh"
              ? "AI 做完这一轮了"
              : "Agent turn complete";
      await postActivityBestEffort({ cwd: root, port: params.port, message });
      return 0;
    }
    case "session-start": {
      const payload = parseHookPayload(await readStdinText()) ?? {};
      await printHookAnswer(params.target, async () => {
        const { known, ...place } = locate(payload);
        if (!known) return null;
        return { root: place.root, answer: await answerSessionHook(toHookCall(place, payload)) };
      });
      return 0;
    }
    case "stop": {
      const payload = parseHookPayload(await readStdinText()) ?? {};
      await printHookAnswer(params.target, async () => {
        const { known, ...place } = locate(payload);
        if (!known) return null;
        for (const root of queueSessionChecks(toHookCall(place, payload))) {
          startQueuedChecks(root, params);
        }
        return null;
      });
      return 0;
    }
    case "checks": {
      const root = params.project ?? findProjectRoot(params.typedIn) ?? params.typedIn;
      type Check = Parameters<typeof postActivityBestEffort>[0]["check"];
      const tellPage = ([nodeId]: string[], message: string, check: Check) =>
        postActivityBestEffort({ cwd: root, port: params.port, message, nodeId, check });
      // Whoever sits at the computer comes first.
      os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL);
      const stop = new AbortController();
      onEndRequest(() => stop.abort());
      await runQueuedChecks({
        root,
        planPath: params.planPath,
        locale: params.locale,
        signal: stop.signal,
        onStart: (nodeIds, name) => void tellPage(nodeIds, name, "starts"),
        onEnd: (nodeIds, name, run) => tellPage(nodeIds, name, run ?? {}),
      });
      await removeLeftovers();
      return 0;
    }
    case "install": {
      const root = params.project ?? findProjectRoot(params.typedIn) ?? params.typedIn;
      const { scope } = params;
      const prefix = params.commandPrefix?.trim() || undefined;
      const detected = detectInstalledTerminals(root);
      const terminals: TerminalName[] =
        params.target === "all"
          ? [...TERMINALS]
          : params.target !== "auto"
            ? [params.target]
            : detected.length > 0
              ? detected
              : ["claude"];
      const files = planHookFiles(root, terminals, { scope, prefix });
      const hasCodex = terminals.includes("codex");
      const notifySnippet = generateCodexConfigTomlSnippet(prefix);

      if (params.printOnly) {
        const contents: Record<string, unknown> = Object.fromEntries(
          files.map((file) => [file.label, file.content]),
        );
        if (hasCodex) contents[".codex/config.toml (snippet)"] = notifySnippet;
        const isClaudeOnly = terminals.length === 1 && terminals[0] === "claude";
        const shown = isClaudeOnly ? files[0]?.content : contents;
        process.stdout.write(`${JSON.stringify(shown, null, 2)}\n`);
        return 0;
      }

      const zh = params.locale === "zh";
      const say = (chinese: string, english: string) => console.log(zh ? chinese : english);
      const committed = writeHookFiles(root, files, scope);
      const isElsewhere = scope === "project" && root !== params.typedIn;
      const written = files.map((file) => `${file.terminal} → ${file.label}`);
      say(
        `已装好 PlanLens 钩子${scope === "global" ? "，对这台电脑上所有用 PlanLens 的项目生效" : isElsewhere ? `（${root}）` : ""}：${written.join("、")}`,
        `Installed planlens hooks${scope === "global" ? " for every project on this computer that uses PlanLens" : isElsewhere ? ` in ${root}` : ""}: ${written.join(", ")}`,
      );
      if (committed.length > 0) {
        say(
          `这些文件里还有别的设置，所以 git 仍然看得到：${committed.join("、")}。团队也用 PlanLens 时，才提交其中 PlanLens 的部分。`,
          `These also hold other settings, so git still sees them: ${committed.join(", ")}. Commit the PlanLens part only if your team uses PlanLens too.`,
        );
      }
      if (hasCodex) {
        say(
          "Codex 要你同意后才会运行新的钩子：在 Codex 里输入 /hooks。",
          "Codex runs new hooks only after you approve them: type /hooks in Codex.",
        );
        if (scope === "project" && !prefix && !isPlanlensOnPath()) {
          say(
            `AGENTS.md 里写的是 planlens 命令，现在还不能直接运行。先运行：npm link "${PACKAGE_ROOT}"`,
            `AGENTS.md calls "planlens", which is not on your PATH yet. Run: npm link "${PACKAGE_ROOT}"`,
          );
        }
        say(
          `可以不做：想让 Codex 每轮结束时告诉 PlanLens，就把这一行加进 ~/.codex/config.toml：\n  ${notifySnippet}`,
          `Optional Codex notify snippet for ~/.codex/config.toml:\n  ${notifySnippet}`,
        );
      }
      return 0;
    }
    case "remove": {
      const root = params.project ?? findProjectRoot(params.typedIn) ?? params.typedIn;
      const { scope } = params;
      const say = (chinese: string, english: string) =>
        console.log(params.locale === "zh" ? chinese : english);
      const terminals =
        params.target === "auto" || params.target === "all" ? TERMINALS : [params.target];
      const { removed, unreadable } = removeHookFiles(root, terminals, scope);
      if (removed.length === 0 && unreadable.length === 0) {
        say("这里没有装 PlanLens 钩子。", "There are no PlanLens hooks here.");
      }
      if (removed.length > 0) {
        const records = [path.join(root, ".planlens"), sharedFolder(root)].filter(
          (folder) => folder !== null && existsSync(folder),
        );
        say(
          `已拆掉 PlanLens 钩子：${removed.join("、")}。别的设置没动。`,
          `Took the PlanLens hooks out of ${removed.join(", ")}. Other settings are as they were.`,
        );
        if (records.length > 0) {
          say(
            `规矩和记录还留着，想一起删掉就删：${records.join("、")}`,
            `The rules and records are kept. To delete them as well, delete: ${records.join(", ")}`,
          );
        }
      }
      if (unreadable.length > 0) {
        say(
          `这些文件格式有错，读不了，没有动：${unreadable.join("、")}。改好后再运行一次，或者自己删掉里面带 hook 和 --target 的几条。`,
          `These files cannot be read as JSON and were left alone: ${unreadable.join(", ")}. Repair them and run this again, or delete the entries with "hook" and "--target" yourself.`,
        );
      }
      const left = new Set(
        listHookInstalls(root)
          .filter(({ terminal }) => terminals.includes(terminal))
          .map(({ installed }) => installed),
      );
      if (left.has("global")) {
        say(
          "给整台电脑装的还在，加上 --global 再运行一次。",
          "The hooks for the whole computer are still there. Run it again with --global.",
        );
      }
      if (left.has("project")) {
        say(
          scope === "global"
            ? "这个项目自己的还在，不带 --global 再运行一次。"
            : "这个项目主目录里的还在，到那里再运行一次。",
          scope === "global"
            ? "The hooks of this project are still there. Run it again without --global."
            : "The hooks in the main checkout of this project are still there. Run it again in there.",
        );
      }
      return unreadable.length > 0 ? 1 : 0;
    }
    default:
      throw new Error(
        `Unknown hook subcommand: "${params.subcommand ?? ""}". Expected "post-tool", "notify", "session-start", "stop", "install", or "remove".`,
      );
  }
}

function parseProjectFolder(raw: string, typedIn: string): string {
  const folder = path.resolve(typedIn, raw);
  if (raw.trim().length === 0 || !existsSync(folder) || !statSync(folder).isDirectory()) {
    throw new Error(`Invalid --project value: "${raw}". Expected an existing folder.`);
  }
  return realFolder(folder);
}

function parseLang(raw?: string): "zh" | "en" {
  if (raw === undefined || raw === "zh") return "zh";
  if (raw === "en") return "en";
  throw new Error(`Invalid --lang value: "${raw}". Expected zh|en.`);
}

function formatMemoryEntry(entry: JournalEntry): string {
  const event = entry.event;
  const text = {
    decision: () =>
      event.kind === "decision"
        ? `${event.change} ${event.statement} -> ${[event.action, event.selectedOption, event.note].filter(Boolean).join(", ")}`
        : "",
    attempt: () =>
      event.kind === "attempt"
        ? `${event.result} ${event.text}${event.reason ? ` (${event.reason})` : ""}`
        : "",
    lesson: () => (event.kind === "lesson" ? event.text : ""),
    milestone: () => (event.kind === "milestone" ? event.label : ""),
    signoff: () =>
      event.kind === "signoff"
        ? `${event.action} ${event.title}${event.note ? ` (${event.note})` : ""}`
        : "",
  }[event.kind]();
  const mark = entry.retracted ? " [withdrawn]" : entry.resolvedBy ? " [settled]" : "";
  return `${event.at.slice(0, 16)}  ${event.id}  ${event.kind}${mark}: ${text}`;
}

function formatMilestone(item: Milestone): string {
  const date = item.deliveredAt?.slice(0, 10) ?? (item.delivered ? "delivered " : "open      ");
  const elsewhere = item.inPlan ? "" : " [not in this plan]";
  return `${date}  ${safeId(item.id)}: ${item.title}${elsewhere}`;
}

function runMemory(params: {
  cwd: string;
  subcommand?: string;
  id?: string;
  reason?: string;
  planPath?: string;
  all: boolean;
  json: boolean;
}): number {
  const { cwd, reason } = params;
  const id = params.id?.trim() ?? "";
  switch (params.subcommand) {
    case "add":
      throw new Error(
        'Write a lasting requirement down with "planlens rule set", and an approach that does not work with "planlens deadend add".',
      );
    case "list": {
      const journal = readJournal(cwd);
      const entries = journal.entries.filter(
        (entry) => params.all || (!entry.retracted && !entry.resolvedBy),
      );
      if (params.json) {
        console.log(maskedJson(cwd, entries, 2));
      } else {
        console.log(entries.length > 0 ? entries.map(formatMemoryEntry).join("\n") : "No records.");
      }
      if (journal.readError) console.error(`planlens: journal unreadable: ${journal.readError}`);
      return journal.readError ? 1 : 0;
    }
    case "milestones": {
      // The journal still knows what other branches delivered when this plan cannot be read.
      let plan: Pick<Blueprint, "nodes" | "iterations"> = { nodes: [] };
      try {
        plan = loadBlueprintFromDisk(cwd, params.planPath);
      } catch (err: unknown) {
        console.error(`planlens: plan unreadable: ${err instanceof Error ? err.message : err}`);
      }
      const items = listMilestones(plan, readJournal(cwd).entries);
      if (params.json) console.log(maskedJson(cwd, items, 2));
      else console.log(items.map(formatMilestone).join("\n") || "No milestones.");
      return 0;
    }
    case "retract": {
      const entry = readJournal(cwd).entries.find((item) => item.event.id === id);
      if (!entry) throw new Error(`No record with id "${id}".`);
      if (entry.event.kind !== "attempt" && entry.event.kind !== "lesson") {
        throw new Error(
          "Only approaches and lessons can be withdrawn. Change decisions in the workbench.",
        );
      }
      if (!entry.retracted) {
        appendJournalEvents(cwd, [
          { kind: "retract", source: "agent", targetId: id, ...(reason ? { reason } : {}) },
        ]);
      }
      console.log(`Withdrawn ${id}`);
      return 0;
    }
    default:
      throw new Error(
        `Unknown memory subcommand: "${params.subcommand ?? ""}". Expected "add", "list", "milestones", "retract", or "purge".`,
      );
  }
}

/** One line from the person at the terminal; null when they cancel. */
function askTerminal(question: string, hidden = false): Promise<string | null> {
  if (hidden) process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({
    input: process.stdin,
    output: hidden ? silent : process.stdout,
    terminal: true,
  });
  return new Promise((resolve) => {
    rl.on("SIGINT", () => rl.close());
    rl.once("close", () => {
      if (hidden) process.stdout.write("\n");
      resolve(null);
    });
    rl.question(hidden ? "" : question, (answer) => {
      resolve(answer);
      rl.close();
    });
  });
}

/** Cannot be undone, so it only runs for a person at a terminal, never for an agent. */
async function runMemoryPurge(cwd: string, id?: string, planPath?: string): Promise<number> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "memory purge cannot be undone, so a person has to run it in a terminal. Do not paste the value into a chat.",
    );
  }
  const confirm = async (question: string) =>
    (await askTerminal(`${question} Type "yes" to continue: `))?.trim() === "yes";
  const replaceFirst =
    "If it was a password or key, replace it: git history and the AI tools' own session logs may still hold it.";

  if (id) {
    const { rules, entries } = loadRules(cwd, { locale: "en", planPath });
    const rule = findRule(rules, id);
    const example = findExampleRecords(loadExamples(cwd), id).at(-1);
    const entry = entries.find((item) => item.event.id === id);
    if (rule) console.log(`${rule.label}: ${rule.current.text}`);
    else if (example) console.log(`${example.label}: ${example.title}`);
    else if (entry) console.log(formatMemoryEntry(entry));
    else throw new Error(`No rule, example or record with id "${id}".`);
    const question = rule
      ? "Every version of this rule will be erased for good, and it is no longer sent."
      : example
        ? "Every wording of this example will be erased for good, and it no longer runs."
        : "Its text will be erased for good; id, date and outcome stay.";
    if (!(await confirm(question))) {
      console.log("Nothing was changed.");
      return 1;
    }
    const label = rule?.label ?? example?.label;
    if (label === undefined) {
      eraseRecord(cwd, id);
      console.log(`Erased the text of ${id}. ${replaceFirst}`);
      return 0;
    }
    const { left, unreadable } = rule
      ? eraseRule(cwd, id, { locale: "en", planPath })
      : eraseExample(cwd, id);
    console.log(`Erased the text of ${label} from the journal. ${replaceFirst}`);
    if (left.length > 0) {
      console.log(
        `These files still hold its text, or a part of it:\n  ${left.join("\n  ")}\n"planlens memory purge" without an id erases a value from them.`,
      );
    }
    if (unreadable.length > 0) console.log(`Could not be read:\n  ${unreadable.join("\n  ")}`);
    return left.length + unreadable.length > 0 ? 1 : 0;
  }

  const value = (await askTerminal("Value to erase (not shown while typing): ", true))?.trim();
  if (!value) {
    console.log("Nothing was changed.");
    return 1;
  }
  if (value.length < MIN_ERASED_LENGTH) {
    throw new Error(
      `Type at least ${MIN_ERASED_LENGTH} characters, or erase one record by its id.`,
    );
  }
  const root = realFolder(cwd);
  const show = (title: string, hits: EraseHit[]) => {
    if (hits.length === 0) return;
    console.log(title);
    for (const { file, count } of hits) {
      console.log(`  ${isInside(file, root) ? path.relative(root, file) : file}  (${count})`);
    }
  };
  const byHand = "Edit these by hand, overwriting them would break the record:";
  const scan = findInRecords(cwd, value);
  show("Found in:", scan.hits);
  show(byHand, scan.manual);
  if (scan.unreadable.length > 0) {
    console.log(`Could not be read:\n  ${scan.unreadable.join("\n  ")}`);
  }
  if (scan.hits.length === 0) {
    if (scan.manual.length === 0) console.log("Not found in any PlanLens record.");
    return scan.manual.length + scan.unreadable.length > 0 ? 1 : 0;
  }
  console.log("Stop running AI sessions and the workbench first, or they may write it again.");
  if (!(await confirm("Every place found will be overwritten with asterisks."))) {
    console.log("Nothing was changed.");
    return 1;
  }
  const { erased, left } = eraseFromRecords(cwd, value);
  show("Erased from:", erased);
  show("Still there, run this again:", left.hits);
  show(byHand, left.manual);
  console.log(replaceFirst);
  return left.hits.length + left.manual.length + left.unreadable.length > 0 ? 1 : 0;
}

async function runContext(params: {
  cwd: string;
  sync: boolean;
  nodeId?: string;
  json: boolean;
  planPath?: string;
  locale: "zh" | "en";
}): Promise<number> {
  const { locale, planPath } = params;
  const zh = locale === "zh";
  const snapshot = await loadWorkspaceSnapshot(params.cwd, { planPath, locale });
  const config = loadProjectContextConfig(params.cwd);
  if (params.sync) {
    const unreadable = listUnreadableRules(params.cwd, config);
    if (unreadable.length > 0) {
      console.error(
        `planlens: some rules cannot be read, context pack left as is: ${unreadable.join("; ")}`,
      );
      return 2;
    }
    for (const message of maintainProjectMemory(params.cwd, snapshot)) {
      console.error(`planlens: project memory upkeep failed: ${message}`);
    }
  }
  const requests = loadRequests(params.cwd);
  const ctx = buildProjectContextSnapshot({
    cwd: params.cwd,
    snapshot,
    config,
    requests,
    targetNodeId: params.nodeId,
    locale,
  });
  if (params.sync) {
    syncContextPackToDisk(params.cwd, ctx);
    ctx.contextPackSynced = true;
  }
  if (params.json) {
    console.log(maskedJson(params.cwd, ctx, 2));
  } else {
    const { issues, metrics } = ctx.health;
    const { ruleCount, lockedDecisionCount, acceptedContractCount } = metrics;
    const { estimatedTokens, budgetTokens, truncated } = ctx.compiledPacket;
    const state = ctx.contextPackSynced
      ? zh
        ? "是最新的"
        : "up to date"
      : zh
        ? "不是最新的，加 --sync 重写"
        : "not up to date, --sync writes it again";
    const lines = zh
      ? [
          `项目：${snapshot.blueprint.title}`,
          `规矩 ${ruleCount} 条，拍过板的问题 ${lockedDecisionCount} 个，做好的里程碑 ${acceptedContractCount} 个`,
          `发给 AI 的内容约 ${estimatedTokens} token，最多 ${budgetTokens}${truncated ? "，放不下的缩短了" : ""}`,
          `${ctx.contextPackPath}：${state}`,
        ]
      : [
          `Project: ${snapshot.blueprint.title}`,
          `${ruleCount} rule(s), ${lockedDecisionCount} question(s) decided, ${acceptedContractCount} finished milestone(s)`,
          `An agent is sent about ${estimatedTokens} tokens of ${budgetTokens}${truncated ? ", shortened to fit" : ""}`,
          `${ctx.contextPackPath}: ${state}`,
        ];
    const heading = zh ? `要留意的 (${issues.length})：` : `Needs a look (${issues.length}):`;
    const nothing = zh ? "没有要留意的。" : "Nothing needs a look.";
    lines.push("", issues.length > 0 ? heading : nothing);
    for (const { title, remediation, severity } of issues) {
      const mark = severity !== "high" ? "" : zh ? "【要紧】" : "[serious] ";
      lines.push(`  - ${mark}${title}`, `    ${remediation}`);
    }
    console.log(maskKnownSecrets(params.cwd, lines.join("\n")));
  }
  return ctx.health.status === "drifted" ? 2 : 0;
}

function printResult(root: string, { output, exitCode }: CommandResult): number {
  const text =
    typeof output === "string" ? maskKnownSecrets(root, output) : maskedJson(root, output, 2);
  (exitCode === 0 ? process.stdout : process.stderr).write(`${text}\n`);
  return exitCode;
}

async function main(): Promise<number> {
  const rawArgv = process.argv.slice(2);
  const doubleDashIdx = rawArgv.indexOf("--");
  const headArgv = doubleDashIdx === -1 ? rawArgv : rawArgv.slice(0, doubleDashIdx);
  const tailArgv = doubleDashIdx === -1 ? [] : rawArgv.slice(doubleDashIdx + 1);

  const { args, skillRequested, skillDir } = extractOptionalSkillFlag(headArgv);

  const parsed = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      demo: { type: "boolean", default: false },
      port: { type: "string" },
      project: { type: "string" },
      plan: { type: "string" },
      "no-open": { type: "boolean", default: false },
      readonly: { type: "boolean", default: false },
      cmd: { type: "string" },
      node: { type: "string" },
      "all-changed": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      target: { type: "string" },
      id: { type: "string" },
      base: { type: "string" },
      title: { type: "string" },
      path: { type: "string", multiple: true },
      "not-for": { type: "string" },
      forbid: { type: "string", multiple: true },
      quote: { type: "string" },
      from: { type: "string", multiple: true },
      for: { type: "string", multiple: true },
      reason: { type: "string" },
      lang: { type: "string" },
      all: { type: "boolean", default: false },
      "from-plan": { type: "boolean", default: false },
      print: { type: "boolean", default: false },
      global: { type: "boolean", default: false },
      sync: { type: "boolean", default: false },
      remove: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (parsed.values.help) {
    console.log(HELP_TEXT);
    return 0;
  }

  if (parsed.values.version) {
    console.log(readPackageVersion());
    return 0;
  }

  const typedIn = realFolder(process.cwd());
  const project =
    parsed.values.project === undefined
      ? undefined
      : parseProjectFolder(parsed.values.project, typedIn);
  const cwd = project ?? findProjectRoot(typedIn) ?? typedIn;
  /** Records must land in one place even before the first milestone exists. */
  const recordsRoot = project ?? projectRootOrDefault(typedIn);
  /** Run commands where they were typed, unless that is outside the chosen project. */
  const workdirIn = (root: string) => (isInside(root, typedIn) ? typedIn : root);
  // Typed relative to the current folder, but read and shown relative to the project.
  const planPath =
    !parsed.values.plan || path.isAbsolute(parsed.values.plan) || cwd === typedIn
      ? parsed.values.plan
      : path.relative(cwd, path.resolve(typedIn, parsed.values.plan));
  const command = parsed.positionals[0] ?? "open";

  switch (command) {
    case "open": {
      const locale = parseLang(parsed.values.lang);
      if (cwd !== typedIn && !project && !parsed.values.demo) {
        console.log(
          locale === "zh"
            ? `用的是 ${cwd} 里的项目。要单独看这个文件夹，先在这里运行 planlens init。`
            : `Using the project in ${cwd}. To track this folder on its own, run "planlens init" here first.`,
        );
      }
      return runOpen({
        cwd,
        port: parsePort(parsed.values.port),
        demo: parsed.values.demo,
        readonly: parsed.values.readonly,
        noOpen: parsed.values["no-open"],
        planPath,
        locale,
      });
    }
    case "up":
      return runUp(parseLang(parsed.values.lang));
    case "menubar":
      return runMenuBar(parsed.values.remove, parseLang(parsed.values.lang));
    case "init":
      return runInit({
        cwd: project ?? typedIn,
        skillRequested,
        skillDir,
        fromPlan: parsed.values["from-plan"],
        planPath: parsed.values.plan && path.resolve(typedIn, parsed.values.plan),
        locale: parseLang(parsed.values.lang),
      });
    case "wait":
      return runWait({
        cwd,
        port: parsePort(parsed.values.port),
        planPath,
        noOpen: parsed.values["no-open"],
        json: parsed.values.json,
        timeoutSec: parseTimeoutSeconds(parsed.values.timeout),
        locale: parseLang(parsed.values.lang),
      });
    case "note":
      return runNote({
        cwd,
        message: parsed.positionals.slice(1).join(" "),
        nodeId: parsed.values.node,
        port: parsePort(parsed.values.port),
        locale: parseLang(parsed.values.lang),
      });
    case "run": {
      const port = parsePort(parsed.values.port);
      const commandParts = tailArgv.length > 0 ? tailArgv : parsed.positionals.slice(1);
      return runRunWrapper({
        cwd: recordsRoot,
        typedIn: workdirIn(recordsRoot),
        commandParts,
        nodeId: parsed.values.node,
        allChanged: parsed.values["all-changed"],
        port,
        planPath,
        locale: parseLang(parsed.values.lang),
      });
    }
    case "hook": {
      const target = parseHookTarget(parsed.values.target);
      return runHook({
        project,
        typedIn,
        subcommand: parsed.positionals[1],
        extraArgs: parsed.positionals.slice(2),
        port: parsePort(parsed.values.port),
        planPath: parsed.values.plan,
        printOnly: parsed.values.print,
        scope: parsed.values.global ? "global" : "project",
        commandPrefix: parsed.values.cmd,
        target,
        locale: parseLang(parsed.values.lang),
      });
    }
    case "rule":
    case "deadend": {
      const call = {
        root: recordsRoot,
        typedIn: workdirIn(recordsRoot),
        locale: parseLang(parsed.values.lang),
        planPath,
        subcommand: parsed.positionals[1],
        // A text that starts with a dash can only be given after "--".
        rest: [...parsed.positionals.slice(2), ...tailArgv],
        flags: parsed.values,
      };
      return printResult(
        recordsRoot,
        command === "rule" ? runRuleCommand(call) : runDeadEndCommand(call),
      );
    }
    case "example": {
      const ending = new AbortController();
      onEndRequest(() => ending.abort());
      const result = await runExampleCommand({
        root: recordsRoot,
        typedIn: workdirIn(recordsRoot),
        locale: parseLang(parsed.values.lang),
        planPath,
        subcommand: parsed.positionals[1],
        rest: parsed.positionals.slice(2),
        flags: parsed.values,
        readInput: readStdinText,
        signal: ending.signal,
      });
      return printResult(recordsRoot, result);
    }
    case "map": {
      const result = await runMapCommand({
        root: recordsRoot,
        locale: parseLang(parsed.values.lang),
        planPath,
        subcommand: parsed.positionals[1],
        readInput: readStdinText,
      });
      return printResult(recordsRoot, result);
    }
    case "resume": {
      const locale = parseLang(parsed.values.lang);
      const brief = await buildResumeBrief(cwd, { locale, planPath });
      console.log(
        parsed.values.json
          ? maskedJson(cwd, brief, 2)
          : maskKnownSecrets(cwd, renderResume(brief, locale)),
      );
      return 0;
    }
    case "memory":
      if (parsed.positionals[1] === "purge") {
        return runMemoryPurge(recordsRoot, parsed.positionals[2], planPath);
      }
      return runMemory({
        cwd: recordsRoot,
        subcommand: parsed.positionals[1],
        id: parsed.positionals[2],
        reason: parsed.values.reason,
        planPath: parsed.values.plan,
        all: parsed.values.all,
        json: parsed.values.json,
      });
    case "verify":
      return runVerify({
        cwd,
        typedIn: workdirIn(cwd),
        names: [...parsed.positionals.slice(1), parsed.values.node ?? ""].filter(Boolean),
        cmd: parsed.values.cmd,
        allChanged: parsed.values["all-changed"],
        force: parsed.values.force,
        planPath,
        locale: parseLang(parsed.values.lang),
      });
    case "context":
      return runContext({
        cwd,
        sync: parsed.values.sync,
        nodeId: parsed.values.node,
        json: parsed.values.json,
        planPath,
        locale: parseLang(parsed.values.lang),
      });
    case "status":
      return runStatus({
        cwd,
        json: parsed.values.json,
        planPath,
        locale: parseLang(parsed.values.lang),
      });
    default:
      throw new Error(`Unknown command: "${command}". Run "planlens --help" for usage.`);
  }
}

// `planlens resume | head` stops reading early, and a terminal can be closed. The work still goes on.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", ({ code }: NodeJS.ErrnoException) => {
    if (code !== "EPIPE" && code !== "EIO") process.exitCode = 1;
  });
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`planlens: ${message}`);
    process.exitCode = 1;
  });
