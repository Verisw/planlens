<div align="center">

<img src="docs/assets/logo.svg" alt="" width="112" />

# PlanLens

**Keep a long project built with AI on track: management, progress and coordination in one place**

Build something with AI for a while and you lose track of what is there and how far it is, and the AI drifts away from what you wanted.<br />
PlanLens runs on your own computer. Keep writing code with Claude Code, Codex and other AI tools in your terminal, and it keeps track for you.<br />
A glance at the menu bar or at the page tells you in five seconds.

[English](README.md) · [简体中文](README.zh-CN.md)

[![Node >= 18](https://img.shields.io/badge/node-%3E%3D18-18181b?style=flat-square)](https://nodejs.org/)
[![Zero Runtime Deps](https://img.shields.io/badge/runtime%20deps-0-16a34a?style=flat-square)](package.json)
[![Local-Only](https://img.shields.io/badge/bind-127.0.0.1%20only-2563eb?style=flat-square)](#security)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-52525b?style=flat-square)](LICENSE)

<br />

<img src="docs/assets/home-en.png" alt="The PlanLens home page: whether something is broken, then what needs you" width="100%" />

</div>

---

## What It Solves

|                  | Trouble in long projects built with AI                                            | What PlanLens does                                                                                                                                                                                                                                                                                        |
| ---------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Management**   | The next session has forgotten what you asked for, and the work drifts            | Your standing requests become **rules** and reach the AI at the start of every session                                                                                                                                                                                                                    |
| **Management**   | What was fixed today breaks again next week                                       | A bug fix leaves an **example** behind: run it like this, this should come out. It runs again whenever the code changes, turns red when it breaks and says what differs                                                                                                                                   |
| **Management**   | The AI builds a second version of what is there                                   | When an AI begins a new source file, it is shown the files most like it and where the documents speak of the same thing: it goes on with what is there, or tells you why not                                                                                                                              |
| **Management**   | The AI keeps trying what already failed                                           | An abandoned approach is kept with its reason as a **dead end**, and later sessions are warned                                                                                                                                                                                                            |
| **Progress**     | You no longer know what is built and how far it is                                | The **map** shows the parts, which of them work, which are half finished and what is missing. The **home page** says first whether something is broken, then what needs you. On a Mac you need not even open it: a light in the menu bar tells. What the program can find out itself, it does not ask you |
| **Progress**     | You take over a project and cannot see what it does                               | An AI reads the code and maps **what works, what is half finished** and what builds on what, so that you see at once which part breaks later                                                                                                                                                              |
| **Coordination** | Several AIs work at once and you cannot tell who does what                        | Everything **in work** hangs below the part of the map it belongs to: what it is, on which branch and when it was last touched. Open the part to see the steps so far                                                                                                                                     |
| **Coordination** | One AI leads the others, and you cannot tell what it sent out and what came of it | What it sends to other terminals stands together: what you told it, how much is in work, done or failed, and one line on each result. What it writes to them is not kept as something you asked for                                                                                                       |
| **Coordination** | A new session has to find its way around the project                              | Every session starts with one page: the parts, what builds on what, where the code is and what other branches are working on. The places are checked right then, and what was changed since the map was drawn says so                                                                                     |

Coordination here means one person working with several AIs: PlanLens sees every branch and worktree on this computer, and nothing on anybody else's.

No documents to write first and no tasks to set up. Your `CLAUDE.md` stays as it is; for Codex a short block is added at the end of `AGENTS.md` and taken out again with the hooks. All data stays on your computer. PlanLens calls no model itself and has no runtime dependencies.

---

## See the Demo in One Line (Nothing to Install)

```bash
npx https://github.com/Verisw/planlens/releases/latest/download/planlens.tgz --demo
```

You need Node.js 18 or newer. This opens a demo project at `http://127.0.0.1:4310/`, writes no files and needs no Git repository. You can switch between English and Chinese at the top.

## Use It in Your Project

```bash
npm install -g https://github.com/Verisw/planlens/releases/latest/download/planlens.tgz

cd /path/to/your/repo
planlens hook install --target auto   # finds the AI tools this project uses and installs the hooks
planlens open                         # opens the page
```

It is neither a plugin nor a skill, so `/plugin` does not list it. `hook install` adds a few hooks to the settings your AI tool keeps for this project. From then on the tool runs PlanLens by itself when a session starts, after a compaction, after an edit and when the agent stops, and the AI is told what is built, what is not finished and what it lacks, and which rules hold. In Claude Code, `/hooks` shows them.

To upgrade, run the first line again, and then `planlens hook install` in every project that has the hooks, which brings them up to date as well. To stop using it, run `planlens hook remove` in every project that has the hooks, once more with `--global` if you installed them for the whole computer, and `planlens menubar --remove` if it is in the menu bar; then `npm uninstall -g planlens`. Other settings stay as they are, and it says in which folders the rules and records are kept.

An existing project needs no preparation. To see what is already built, click **Have an AI map what is built** on the page: the AI you choose reads the code, the commits and the documents, draws a graph of the features and what builds on what, and changes nothing. Only what can be used today counts as there. Code that was never connected, is off by default or waits for something else is marked as half finished, with a word on what is missing. The program checks that the code of every part is really there, and points out what nothing but tests mentions. When an AI says that an unfinished part can be used now, that alone does not finish it: its checks have to pass. You need not accept what is already there; from then on the page shows which part was changed and which one broke.

The map has to follow the code, or it misleads. When new code is committed that is on no part of it, or a part was moved or changed a lot, an AI with hooks is told at once and brings the map up to date. Without hooks the page says what is missing, next to the button **Have an AI update the map**.

`planlens init` writes an empty plan, notes the commit from which changes count, and lists the packages, common commands and rule files the project has, without changing any of them. A Markdown plan in the project is only mentioned; run `planlens init --from-plan` to use it.

To connect all your terminals at once, install the hooks for the whole computer with `planlens hook install --target all --global`, and run `planlens init` in every project you want looked after; elsewhere they stay silent. They work at once, also in sessions of Claude Code and Antigravity that are already open; Codex first wants your consent under `/hooks`. Where a project has hooks of its own, take those out with `planlens hook remove`, or everything runs twice. What PlanLens keeps in `.planlens/` stays out of commits.

### In the Menu Bar of a Mac

```bash
planlens menubar --lang en
```

<p align="center">
  <img src="docs/assets/menubar-en.png" alt="The list in the menu bar: something is broken in the web shop, all is well in the ledger, and somebody is at its monthly report" width="440" />
</p>

No browser needed: there is a **P** at the top right of the screen, and the light in it is green when all is well, red when something is broken, and orange with a number when something waits for you. Click it to see how each project stands and who is doing what; click a project to open it in a window of its own. It only notifies you when something breaks or needs you. Turn on **Open at login** under "⋯", and after a restart it opens the projects that were open before. To take it away, run the same with `--remove`.

The app is built on your computer, which takes Apple's command line tools (`xcode-select --install`).

## Day to Day

1. **Just say it.** Tell the AI "from now on, show amounts with two decimals" and it records a rule. If it forgets to, the page lists the sentence as possibly missed.
2. **Leave an example when you fix a bug.** The AI first stores an example that shows the problem and fails, then fixes it and runs it again. From then on it is on guard. When you have time, confirm it with one click: once confirmed, breaking it turns the page red.
3. **No need to look at everything that is done.** Work is done once its checks pass. You are only asked to look at what no command can tell, such as how something looks, and told where to go and what should come out.
4. **Then forget about it.** When the code changes, checks and examples run again once the AI stops. If one breaks, the home page turns red and the AI is told what differs.

<p align="center">
  <img src="docs/assets/example-en.png" alt="An example from a bug fix: before and now side by side, on guard whether confirmed or not" width="100%" />
</p>

---

## What It Costs in Tokens

How things stand, the map and what is in work are worked out by a program on your computer, and it runs the checks as well. It calls no model and **costs no tokens**. Only the text that reaches an AI does:

| When                                                                                       | About how much                                             |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| A session starts: one page about the project and its rules, and once more after compaction | 2,000 to 3,000                                             |
| A helper agent that changes code is sent out                                               | 1,000 to 1,500; none as long as the project has no rules   |
| A file with a rule is edited, the map falls behind, something breaks                       | A few sentences, as a rule once for each                   |
| An AI begins a new source file                                                             | 400 to 900, at most once in 20 minutes for each agent      |
| An AI maps what is built                                                                   | It reads the code once; later only what the map is missing |

These are estimates from the length of the texts in two real projects. More rules make the page longer, up to about 9,000 characters. Without hooks it costs nothing, and the AI gets none of it.

---

## How the Guardrails Work

- **Checks decide what is done.** Work is done once its checks pass and it is committed; when it breaks after that, the page turns red. Work that nothing checks, and that comes without a word on how to look at it, is not done: the AI has to add that. Features that are already there are guarded the same way.
- **Look first, then begin:** when an AI begins a new source file, the program compares words and names the six older files most like it, also one that was just deleted, and two places in the documents that speak of the same thing. The AI is asked to decide: go on with what is there; do it the way that was settled, and ask you before any other; or say in its reply how a second version differs. Each agent is asked at most once in 20 minutes. Only new files are looked at: what is written a second time inside an old file goes unnoticed.
- **Examples are on guard from the start.** They run without waiting for you, and when one fails, the AI finds out which side is wrong. For what you confirmed, an AI can only propose another wording, and you choose.
- **Only the code as it is now counts.** Once the code changes, earlier passes and failures no longer count, and the check runs again when the code has settled and the computer can keep up. A failure in the background is run a second time at once and only counts if it fails again.
- **Only where the code is.** While a feature is on another branch, nothing turns red here; once it is merged, its examples guard this branch too. A new worktree without its dependencies only says what is missing and checks again when that is there.
- **You see what is in work.** Everything hangs below the part of the map it belongs to: what is being written in this folder, and what other branches and worktrees committed in the last three days without merging it. With hooks installed it also says which task the AI was given, or what you asked for. Once it is merged, the checks run again.
- **What a leading AI sends out stands below it.** When you talk to one AI and that sends the work to other terminals, its tasks are one group on the home page and one line in the menu bar. What it writes to them does not count as yours: it becomes no rule and is not quoted as your words. When something breaks in the meantime, only the one that leads hears of it and the others are told to keep to their task, so that not every terminal sets out to repair it. This works for tasks sent through Orca.
- **Nothing runs behind your back.** Only what somebody ran or clicked on this computer before runs by itself, never what a repository brings along. What changes data or cannot run twice never does.
- **Only your word counts as yours.** What you accepted stays accepted until you send it back or change a decision; a later code change is only noted. An acceptance that came with a repository only means that the work is already there.
- **Only you release what you sent back.** Reworked code that passes is shown as done again and waiting for your look. Running a check again without changing anything does not count.
- **No plan needed.** Where rules, dead ends and examples touch files, a card grows there, which you can rename and merge.
- **Several projects at once.** “All projects” shows for each of them how it stands, in one sentence, with what is broken first.

## Rules and Memory

- **One list:** what you ask for, what you write when accepting or sending back, and the decisions in effect. A rule can be limited to certain files. A note marked "only this time" does not become a rule.
- **Changes are visible:** when an AI changes a rule, the page shows it before and after, and you can undo it. Every version is kept. An edit based on an outdated version is refused; if two versions do disagree, the page asks you to merge them.
- **Forbidden words are checked by the program:** a rule can name words or patterns, and new code that contains them is pointed out.
- **Dead ends** always have a reason. A large block of code that is taken out after a failing test is noted by itself, for you to confirm.
- **Pick up where you left off:** `planlens resume` shows progress, the next step, the rules, what already failed, the parts the project consists of and what other branches are working on. With hooks installed, every supported tool except Cursor receives it automatically, and again after compaction. An agent in a worktree of its own gets the progress of the whole project as well.
- **No old words for an AI:** that page is worked out anew each time. Every place in the code is compared with the files as they are, and a part that was changed since the map was drawn says so, so that the AI goes by the code.
- **No silent data loss:** concurrent writes are locked, and damaged files are backed up before anything replaces them.

**Where it is kept:** in a Git repository in `<git common dir>/planlens/`. All worktrees share it, removing a worktree does not delete it, and `git add` never picks it up. Folders without Git use `.planlens/memory/`. It does not travel with `git clone` or to another computer.

---

## Optional: Working from a Plan

When you want to settle the approach first, write a request on the page, or turn a Markdown plan into one with `planlens init --from-plan`. The plan is kept in `.planlens/blueprint.json`:

- **Questions for you:** what the AI is unsure about becomes a question with options and their consequences, answered with one click.
- **Dispatch:** write a request on the page and send it to any AI tool, together with the rules, related history and a list of what is already built. When the AI did not get it done, the home page says so, and why.
- **Graph:** see which features and milestones depend on which. Click one to mark what is up and down from it; sending one back marks what it affects.
- **Delivery:** commits the files it shows you, locally. All that is done in this round counts as accepted at once and is folded away; what fails or waits for your look stays open. It never pushes or merges.

What an AI receives is limited in length: rules about the task at hand in full, the others by title, finished iterations in one line each, with their details in `.planlens/iterations/`. “Worth a look”, under “Context”, points out results that were not checked again, rules that disagree and changes outside of the plan.

<p align="center">
  <img src="docs/assets/graph-en.png" alt="The graph of milestones with details on the right" width="100%" />
</p>

---

## Supported AI Tools

PlanLens needs no particular terminal. What the hooks can do differs between tools:

| Agent / Environment               | How It Connects                                        | Capabilities                                                                                                                                                                                                                                                                                                                               |
| --------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Claude Code**                   | `planlens hook install --target claude`                | Resume brief on start, resume, compaction, and subagent start + edit and test capture + reminders about the rules for the files being edited + a question before a second version is built + your standing requests saved, with a reminder to record them + outdated checks rerun after it stops + `claude -p` runner                      |
| **Antigravity**                   | `planlens hook install --target antigravity`           | Resume brief (sent again in long sessions) + edit and test capture + a question before a second version is built + outdated checks rerun after it stops + `agy` runner                                                                                                                                                                     |
| **Gemini CLI**                    | `planlens hook install --target gemini`                | Resume brief (sent again after compaction) + edit and test capture + reminders about the rules for the files being edited + a question before a second version is built + your standing requests saved, with a reminder to record them + outdated checks rerun after it stops + `gemini` runner                                            |
| **Cursor**                        | `planlens hook install --target cursor`                | Edit and command capture + your standing requests saved (without a reminder to the AI) + outdated checks rerun after it stops + `planlens wait` loop. The resume brief is not sent automatically: run `planlens resume` first                                                                                                              |
| **Codex CLI**                     | `planlens hook install --target codex`                 | Resume brief on start, resume, compaction, and subagent start + reminders about the rules for the files being edited + a question before a second version is built + your standing requests saved, with a reminder to record them + `codex exec` runner. It does not report test results, so PlanLens runs the check itself after it stops |
| **Custom CLI Runner**             | `~/.planlens/runners.json` or `.planlens/runners.json` | Any executable, with `argsTemplate: ["--prompt", "{{prompt}}"]` and optional `modelArgsTemplate` / `models`. One that comes with the repository is marked and shows its command, cannot take the name of a built-in tool, and is only preselected after you chose it once                                                                  |
| **Per-Runner Model Selection**    | New requests, dispatching a milestone, new workspaces  | Choose a model per runner (live Orca discovery, built-in presets, or custom IDs) with `--model` forwarding and a separate memory for each runner                                                                                                                                                                                           |
| **Only save it to the inbox**     | Built in                                               | Writes the whole prompt to `.planlens/request-*.md`, to paste into any AI                                                                                                                                                                                                                                                                  |
| **Orca _(optional enhancement)_** | Auto-detected if `orca` CLI is installed               | Unlocks 1-click worktree attach/create, visible agent terminal tabs, focus-window button, what a leading AI has sent out & auto-closing terminals on node acceptance / re-dispatch                                                                                                                                                         |

## Commands

| Command                                                                                                                 | Description                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `planlens` / `planlens open [--port 4310] [--plan plan.md] [--no-open] [--readonly]`                                    | Opens the page on this computer (`127.0.0.1`), or the one that is open already                                                                                                                                                                                                                                                                        |
| `planlens --demo [--port 4310] [--no-open]`                                                                             | Launch zero-disk-write interactive demo mode                                                                                                                                                                                                                                                                                                          |
| `planlens up`                                                                                                           | After a restart of the computer, opens the projects that were open, each at its old address. Not those ended with Ctrl-C or removed from the list                                                                                                                                                                                                     |
| `planlens menubar [--remove]`                                                                                           | Puts PlanLens in the menu bar of a Mac, or takes it away                                                                                                                                                                                                                                                                                              |
| `planlens init [--from-plan [--plan <file>]] [--skill [dir]]`                                                           | Writes an empty plan, notes the commit from which changes count, and lists the packages, commands and rule files the project has; a plan without a starting point gets one when you run it again. `--from-plan` takes over a Markdown plan (`--plan` says which; finished tasks are left out), `--skill` copies the guide for agents                  |
| `planlens map [show \| set < map.json]`                                                                                 | For an AI: alone it prints how to draw a map of what works and what is not finished, `show` prints the one there is, `set` checks paths and edges and stores it. Storing it again replaces the old one: of what somebody has begun only the text and the checks change, and what you have judged stays                                                |
| `planlens wait [--timeout <sec>] [--json]`                                                                              | Block until browser approval/new requirement arrives; print structured JSON/Markdown to `stdout`                                                                                                                                                                                                                                                      |
| `planlens run [--node <id>] [--all-changed] -- <cmd...>`                                                                | Runs a command as usual and records its result in `.planlens/evidence.json`                                                                                                                                                                                                                                                                           |
| `planlens verify [<milestone or example id>...] [--force]`                                                              | Runs the check of a milestone and the examples made for it, or the examples you name. Without ids it runs all that has no result for the code as it is and may run by itself, and lists what fails now and what only runs when you name it. Exits with `1` when something fails. A pass is reused while the code is the same; `--force` runs it again |
| `planlens verify --cmd "<cmd>" [--node <id>] [--all-changed] [--force]`                                                 | Runs this command, records the result and exits with the same code; `--all-changed` records it for every milestone that has begun                                                                                                                                                                                                                     |
| `planlens example add [--node <id>] [--path <path>]... < example.json`                                                  | Store one example or a list and run each once; prints how to write one when it gets no input                                                                                                                                                                                                                                                          |
| `planlens example set <id> --base <version> [--quote "<owner's words>"] < example.json`                                 | Change an example; name only the fields to replace. What you confirmed stays in force until you decide                                                                                                                                                                                                                                                |
| `planlens example list [<id>...] [--all]` / `planlens example drop <id>`                                                | Show examples, or take back a proposal nobody confirmed                                                                                                                                                                                                                                                                                               |
| `planlens status [--json] [--plan plan.md] [--lang zh\|en]`                                                             | Begins with the same sentence as the page, then what needs you, how milestones and modules stand, and changes outside of the plan. Exits with `2` when something fails, has to be redone or is outside of the plan                                                                                                                                    |
| `planlens context [--sync] [--json]`                                                                                    | Shows how much an AI is sent with a task and what is worth a look; `--sync` writes the text to `.planlens/context-pack.md`. Exits with `2` when something serious is open                                                                                                                                                                             |
| `planlens resume [--json] [--lang zh\|en]`                                                                              | Print a resume brief: progress, next step, rules, and dead ends                                                                                                                                                                                                                                                                                       |
| `planlens rule set "<text>" [--path <path>]... [--not-for "<text>"] [--forbid "<text>"]... [--quote "<owner's words>"]` | Record a rule; to change one, add `--id <id> --base <version>`                                                                                                                                                                                                                                                                                        |
| `planlens rule show (<id>... \| --for <path>...)` / `planlens rule list [--all]`                                        | Print rules in full, or the rules that apply to certain files                                                                                                                                                                                                                                                                                         |
| `planlens rule retire <id> --base <version>` / `planlens rule undo <id> --base <version>`                               | Drop a rule, or undo its latest change                                                                                                                                                                                                                                                                                                                |
| `planlens deadend add "<approach>" --reason "<why>" [--path <path>]...`                                                 | Record an abandoned approach; the reason is required                                                                                                                                                                                                                                                                                                  |
| `planlens deadend list [--all]` / `planlens deadend (confirm \| retract) <id>`                                          | List, confirm, or withdraw dead ends                                                                                                                                                                                                                                                                                                                  |
| `planlens memory list [--all] [--json]`                                                                                 | Show the development journal                                                                                                                                                                                                                                                                                                                          |
| `planlens memory milestones [--json]`                                                                                   | List every milestone already built, on any branch                                                                                                                                                                                                                                                                                                     |
| `planlens memory retract <id> [--reason "<why>"]`                                                                       | Withdraw an attempt or lesson that is out of date                                                                                                                                                                                                                                                                                                     |
| `planlens memory purge [<id>]`                                                                                          | Erase a password that ended up in PlanLens records                                                                                                                                                                                                                                                                                                    |
| `planlens hook install --target <auto\|all\|claude\|codex\|antigravity\|gemini\|cursor> [--global]`                     | Installs the hooks; `--global` does so once for the whole computer, and they only speak up in projects where `planlens init` ran                                                                                                                                                                                                                      |
| `planlens hook remove [--global]`                                                                                       | Takes the hooks out again; other settings stay as they are, and the rules and records are kept                                                                                                                                                                                                                                                        |
| `planlens note [--node <id>] "<message>"`                                                                               | Sends a progress note to the open page and its terminal                                                                                                                                                                                                                                                                                               |

---

## Security

- **Loopback-only binding:** Binds strictly to `127.0.0.1` (never `0.0.0.0`).
- **`Host` & `Origin` protection:** Rejects non-loopback `Host` or `Origin` headers, and API requests started by other websites, with `403` to prevent DNS rebinding and cross-origin attacks.
- **Zero telemetry / zero external calls:** Reading plans, looking at Git, scanning code, preparing context and committing all happen on your computer.
- **Journal masking and isolation:** Values of 8 or more characters with secret-like names in `.env*`, `.npmrc`, and the environment are masked by value before anything is recorded; other secrets are recognized by common formats. Short passwords and ones that look like ordinary words can slip through; erase them with `planlens memory purge`. Recorded text enters prompts marked as history, not instructions.
- **Safe process execution:** Git and custom runners are invoked via `execFile` / `spawn` with `shell: false` (no shell interpolation); `verifyCmd` execution from UI asks for explicit confirmation. Automatic re-runs only use commands that already ran on this computer and examples you confirmed, and are stopped with their child processes after 10 minutes. Only one check runs at a time in a worktree, and when it ends, servers it left in the background are ended with it.
- **Non-destructive workspace management:** Removing a project from the list of all projects only stops its local PlanLens server and unregisters it from `~/.planlens/registry.json` — it **never** deletes source code, Git worktrees, or `.planlens/` records.
- **Local-only delivery commit:** Delivery commits run `git commit` locally excluding `.planlens/`, and never push or merge to remote branches automatically.
- **Read-only & demo isolation:** `--readonly` blocks all mutating APIs (`403`); `--demo` performs zero filesystem writes.

## Where It Stands

Everything above works today, and PlanLens is developed with PlanLens. What was really tried, and what was not:

| How far                                                            | What                            |
| ------------------------------------------------------------------ | ------------------------------- |
| Tried in real sessions; the AI got the page and used it            | Claude Code, Antigravity        |
| The hooks fire, but whether the AI reads the page is not confirmed | Codex                           |
| Built from the official documentation, not run for real yet        | Gemini CLI, Cursor              |
| Systems and browsers it was tried on                               | macOS, Chrome                   |
| Not tried                                                          | Windows, Linux, Safari, Firefox |

There are no numbers yet on what months of use bring. If something gets in your way, please open an issue.

## Limits

- PlanLens can deliver the rules to an AI but cannot guarantee that it follows them, and it does not judge whether two rules contradict each other.
- Standing requests are recognized by wording, so one without words like "from now on" is missed.
- The reminder about similar requests compares words, so it often misses a repeat that is worded differently.
- Dead ends are only noted by themselves when a large block of code is taken out. Record others with `planlens deadend add`.
- The map of what is built is what an AI made of the code. The program only checks that the code is there, whether other code mentions it by name and that nothing runs in a circle, not whether the parts make sense or really work. If they do not, have it drawn again. The texts and edges are from the day it was drawn; the program can only mark which parts were changed since.
- What is in work means the branches and worktrees on this computer, not those of other people. What the task of a helper agent is called and what you asked for only shows with hooks installed; so far only Claude Code provides the names of such tasks. Of an AI that leads others only what it sends through Orca is recognized; what it types straight into another terminal looks like your own typing. What is asked with `claude -p` counts as the words of a script, not as yours.
- Checks are written by an AI as well, so a pass only speaks for what they test. The home page says where there are only self-tests.
- When only a file outside of Git changes, such as `.env`, examples do not run again by themselves.
- In a project unpacked from an archive that contains `.planlens/`, the rules in there count as yours. Look at that folder first when you do not know the project; no command in it runs by itself.
- The app for the menu bar is for the Mac only.

---

## Development

```bash
git clone https://github.com/Verisw/planlens.git
cd planlens
npm install
npm run smoke    # builds server and page, checks types, runs the CLI check and all tests
```

Once it is built, `node dist/cli.js` in place of `planlens` runs it from the source.

The page, the command line and the prompts for agents exist in English and Chinese. Tests check that both have the same keys and that English mode shows no Chinese.

## License

[GNU General Public License v3.0 (GPL-3.0)](LICENSE) © 2026 Verisw / planlens contributors
