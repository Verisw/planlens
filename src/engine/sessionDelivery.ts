import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findAlike, listBegun, listNamed, renderAlike } from "./alike.js";
import { type BrokenItem, listFailures } from "./brokenWork.js";
import { interruptChecks } from "./checkTurn.js";
import { findTaskTitle } from "./crews.js";
import { droppedText } from "./deadEnds.js";
import {
  noteFinished,
  noteOrder,
  notePlaces,
  noteRequest,
  noteTask,
  noteTerminal,
} from "./doing.js";
import { listUnconfirmed } from "./failedApproach.js";
import { type FileNote, listFileNotes, listToldNotes } from "./fileNotes.js";
import { readForeignPrompt } from "./foreignPrompt.js";
import { getHeadSha } from "./gitInspector.js";
import { START_LIMIT_S, type TerminalName } from "./hookInstall.js";
import { findMapGap, nameGap } from "./mapGap.js";
import { quoteMemoryText, safeId } from "./memoryText.js";
import { describePlanProblem, findPlanProblem } from "./planProblem.js";
import { hasQueuedChecks, queueChangedFiles } from "./queuedChecks.js";
import {
  buildResumeBrief,
  renderBroken,
  renderMapGap,
  renderResume,
  renderSubagentBrief,
} from "./resume.js";
import { recordHeard } from "./ruleStore.js";
import { findDispatch } from "./runners.js";
import type { Blueprint } from "./schema.js";
import { explainCommands, projectCommand } from "./selfCommand.js";
import { openSessionState, type SessionState, shortHash, WORKED } from "./sessionState.js";
import { findStandingRequests, typedWords } from "./standingRequest.js";
import { loadBlueprintFromDisk } from "./workspace.js";

export interface HookCall {
  /** The project the agent is in at the moment. */
  root: string;
  /** The one its session was opened in, where the notes about it are kept. */
  home: string;
  terminal: TerminalName;
  payload: Record<string, unknown>;
  locale: "zh" | "en";
  planPath?: string;
}

type HookAnswer = Record<string, unknown>;

/** A hook installed for the project and for the whole computer fires twice for the same event. */
const REPEAT_MS = 10_000;
/** Antigravity never says that it compacted, so a long or old conversation is told again. */
const ANTIGRAVITY_STEPS_PER_BRIEF = 400;
const ANTIGRAVITY_BRIEF_MS = 12 * 60 * 60 * 1000;
const MAX_NOTES_CHARS = 1_500;

const COMPACTED = "compacted";
const DISPATCHED = "dispatched";
const TOLD = "told-";
/** Raised when failures were compared with the code as it is, which takes a moment. */
const LOOKED = "looked";
/** Raised while a brief is worked out. Still there later, the host did not wait for it. */
const OWED = "owed";
const START_LIMIT_MS = START_LIMIT_S * 1_000;
/** Raised whenever the agent is heard of. What is older than that is not from its latest step. */
const HEARD_OF = "heard-of";
/** Raised while the session is at something that another agent has sent. */
const LED = "led";
const BEGUN = "begun-";
/** Raised when an agent was asked whether a new file is a second version of something. */
const ASKED = "asked";
/** What is begun in the meantime belongs to the same thing, or falls under the same question. */
const ASK_AGAIN_MS = 20 * 60 * 1000;

/** What Claude Code calls the tool that sends out a helper; once it was the second. */
const HELPER_TOOLS = new Set(["Agent", "Task"]);
/** Helpers that only look things up; every other one writes code or plans and needs the memory. */
const LOOKUP_AGENTS = new Set(["Explore", "explorer", "statusline-setup", "claude-code-guide"]);

function textField(payload: Record<string, unknown>, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = payload[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

/** For hooks installed by an older version, whose command does not name the terminal. */
export function guessTerminal(
  payload: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): TerminalName {
  if (payload.conversationId !== undefined) return "antigravity";
  if (payload.conversation_id !== undefined) return "cursor";
  // Gemini CLI sets Claude Code's variable as well.
  if (env.GEMINI_PROJECT_DIR) return "gemini";
  return env.CLAUDE_PROJECT_DIR ? "claude" : "codex";
}

/** Null when the host names no session. A helper agent has its own context, so its own state. */
function openState({ home, terminal, payload }: HookCall): SessionState | null {
  const session = textField(payload, "session_id", "conversationId", "conversation_id");
  const helper = textField(payload, "agent_id");
  return openSessionState(home, terminal, session && helper ? `${session}/${helper}` : session);
}

/** Notes for the page what this tool call says about who is at what. */
function noteDoing(call: HookCall, state: SessionState): void {
  const { home, payload } = call;
  const isHelper = payload.agent_id !== undefined;
  const tool = textField(payload, "tool_name") ?? "";
  if (HELPER_TOOLS.has(tool)) {
    const answer = (payload.tool_response ?? {}) as Record<string, unknown>;
    const task = textField((payload.tool_input ?? {}) as Record<string, unknown>, "description");
    const helper = textField(answer, "agentId");
    const own = helper && openState({ ...call, payload: { ...payload, agent_id: helper } });
    const hasEnded = answer.status !== "async_launched";
    if (own && task) noteTask(own, home, { name: task, session: state, hasEnded });
    return;
  }
  notePlaces(state, home, payload, { cwd: textField(payload, "cwd") ?? home, isHelper });
}

/** The session a person talks to; its helpers' edits count as its own. */
function openMainState({ home, terminal, payload }: HookCall): SessionState | null {
  const id = textField(
    payload,
    "session_id",
    "rootConversationId",
    "conversationId",
    "conversation_id",
  );
  return openSessionState(home, terminal, id);
}

function eventOf(payload: Record<string, unknown>): string {
  return textField(payload, "hook_event_name", "hookEventName") ?? "SessionStart";
}

function addContext(event: string, text: string): HookAnswer | null {
  return text ? { hookSpecificOutput: { hookEventName: event, additionalContext: text } } : null;
}

const toldMark = (key: string): string => `${TOLD}${shortHash(key)}`;

/** False when the session has read this note before. */
function claimNote(state: SessionState, { key, ruleId }: FileNote): boolean {
  if (ruleId !== undefined) state.claim(toldMark(ruleId));
  return state.claim(toldMark(key));
}

/** Those the session has not heard of. One that was only counted has been heard of as well. */
function claimBroken(call: HookCall, state: SessionState, items: BrokenItem[]): BrokenItem[] {
  const failures = listFailures(call.root, call.planPath);
  return items.filter(({ ref }) => state.claim(toldMark(failures.get(ref)?.key ?? ref)));
}

/**
 * What broke since the session last heard about it. Of several that are led by another agent each
 * would set out to repair it, so it is for that one to hear and to give to somebody.
 */
async function brokenText(call: HookCall, state: SessionState | null): Promise<string> {
  if (!state || state.has(LED)) return "";
  // Whether something still fails takes a look at the code. Each result gets one, no matter how
  // that ends: a hook that is too slow must not be so with every message.
  const isNews = [...listFailures(call.root, call.planPath).values()].some(
    ({ at, key }) => !state.has(toldMark(key)) && !state.has(LOOKED, Date.now() - Date.parse(at)),
  );
  if (!isNews) return "";
  state.raise(LOOKED);
  const { broken = [] } = await buildResumeBrief(call.root, call);
  return renderBroken(claimBroken(call, state, broken), call.root, call.locale);
}

/** Told once for each version of the map: what is new after that is seen when it is stored. */
const mapMark = ({ mappedRef = "" }: Pick<Blueprint, "mappedRef">): string =>
  toldMark(`map ${mappedRef}`);

/** New code gets its place on the map from the agent that has just committed it. */
const COMMITS_RE = /\bgit\b[^|;&]*\s(?:commit|merge|pull|cherry-pick|rebase)\b/;

async function mapText({ root, locale, planPath }: HookCall, state: SessionState): Promise<string> {
  try {
    const plan = loadBlueprintFromDisk(root, planPath);
    if (state.has(mapMark(plan))) return "";
    const gap = await findMapGap(root, plan, await getHeadSha(root));
    if (!gap || !state.claim(mapMark(plan))) return "";
    return renderMapGap(nameGap(gap, plan.nodes), root, locale);
  } catch {
    // A plan that cannot be read is told on its own.
    return "";
  }
}

/** What the agent has just read need not come again with its first edit. */
function markTold(call: HookCall, state: SessionState | null, text: string): void {
  if (!state) return;
  for (const note of listToldNotes(call.root, text, call)) claimNote(state, note);
}

/**
 * Sends a text once although two copies of a hook ask for it. It counts as delivered only when it
 * is ready: the host may stop a slow hook, and the next one then has to make up for it.
 */
async function deliverOnce(
  state: SessionState | null,
  name: string,
  write: () => Promise<string>,
): Promise<string> {
  if (state && !state.claim(`start-${name}`, REPEAT_MS)) return "";
  state?.raise(OWED);
  const text = await write();
  state?.take(OWED);
  state?.claim(`brief-${name}`, 0);
  return text;
}

/**
 * The task this session was started for. Every session in that terminal finds the same task, so
 * the first one takes it, and it ends when the session is cleared.
 */
function takeDispatch(
  { root }: HookCall,
  state: SessionState | null,
  isCleared: boolean,
): ReturnType<typeof findDispatch> {
  if (isCleared) {
    state?.take(DISPATCHED);
    return null;
  }
  const dispatch = findDispatch(root);
  if (!dispatch || !state || state.has(DISPATCHED)) return dispatch;
  const id =
    dispatch.request?.id ?? process.env.PLANLENS_DISPATCH ?? process.env.ORCA_TERMINAL_HANDLE;
  const shared = openSessionState(root, "dispatch", id);
  if (shared && !shared.claim("taken")) return null;
  state.raise(DISPATCHED);
  return dispatch;
}

function readInstructions(root: string, promptFile: string | undefined): string {
  try {
    return promptFile ? readFileSync(path.join(root, promptFile), "utf8") : "";
  } catch {
    return "";
  }
}

/** `isNew`: the session has just begun. */
async function briefText(
  call: HookCall,
  state: SessionState | null,
  { isNew, isCleared = false }: { isNew: boolean; isCleared?: boolean },
): Promise<string> {
  const { root, locale, planPath } = call;
  const dispatch = takeDispatch(call, state, isCleared);
  if (dispatch && isNew) {
    // The instructions it was started with already hold the project's memory.
    markTold(call, state, readInstructions(root, dispatch.request?.promptFile));
    const more = locale === "zh" ? "需要项目全貌时运行" : "For the full project status run";
    return `${more}: \`${projectCommand("resume", root, locale)}\``;
  }
  const brief = await buildResumeBrief(root, { locale, planPath });
  const text = renderResume(brief, locale, dispatch?.request);
  markTold(call, state, text);
  if (state) claimBroken(call, state, brief.broken ?? []);
  if (brief.mapGap) state?.claim(mapMark(loadBlueprintFromDisk(root, planPath)));
  state?.raise(LOOKED);
  // After a compaction it has forgotten what it was told along with its task.
  return state?.has(LED) ? joinTexts(text, ledText(locale)) : text;
}

async function helperText(call: HookCall, state: SessionState | null): Promise<string> {
  const { root, locale, planPath } = call;
  const text = renderSubagentBrief(await buildResumeBrief(root, { locale, planPath }), locale);
  markTold(call, state, text);
  return text;
}

/** Gemini CLI and Antigravity do not say that a session goes on after a compaction. */
async function briefAfterCompaction(call: HookCall, state: SessionState | null): Promise<string> {
  if (!state?.has(COMPACTED)) return "";
  return deliverOnce(state, COMPACTED, async () => {
    const text = await briefText(call, state, { isNew: false });
    state.take(COMPACTED);
    return text;
  });
}

/** Whether the host has given up on a brief. Before its limit is over somebody can still be at it. */
const isCutOff = (state: SessionState): boolean =>
  state.has(OWED) && !state.has(OWED, START_LIMIT_MS);

/**
 * The brief that a hook was stopped over. Without it an agent goes on after a compaction and knows
 * nothing of the project. Tried once, so that a busy computer does not hold up every prompt.
 */
async function owedBrief(call: HookCall, state: SessionState | null): Promise<string> {
  if (!state || !isCutOff(state) || !state.take(OWED)) return "";
  const text = await (call.payload.agent_id
    ? helperText(call, state)
    : briefText(call, state, { isNew: false }));
  state.claim(`brief-${OWED}`, 0);
  return text;
}

/** Keeps what sounds like a standing request, and tells the agent that it is no rule yet. */
function heardText(call: HookCall, state: SessionState | null, words = ""): string {
  const sentences = findStandingRequests(words);
  const waiting = recordHeard(call.root, sentences, call).filter(
    ({ label }) => state?.claim(`heard-${label}`, REPEAT_MS) ?? true,
  );
  if (waiting.length === 0) return "";
  const zh = call.locale === "zh";
  const lines = waiting.map(
    ({ label, text }) => `- ${safeId(label)}${zh ? "：" : ": "}${quoteMemoryText(text, 240)}`,
  );
  const from = waiting.length === 1 ? safeId(waiting[0]!.label) : zh ? "<编号>" : "<id>";
  const command = projectCommand(
    `rule set "${zh ? "<一句话写清要求>" : "<the requirement in one sentence>"}" --from ${from}`,
    call.root,
    call.locale,
  );
  return [
    zh ? "# 负责人这次的话里可能有长期要求" : "# The Owner May Have Asked for Something Lasting",
    zh
      ? "程序存下了这几句原话，但它们还不是规矩，别的会话看不到："
      : "These words were kept, but they are not rules yet and no other session sees them:",
    ...lines,
    zh
      ? `以后都要遵守的，记成规矩：\`${command}\`。只管这一次的不用处理。`
      : `If it holds from now on, make it a rule: \`${command}\`. If it is meant for this once, leave it.`,
  ].join("\n");
}

/** For a session that is at something another agent has sent. */
const ledText = (locale: "zh" | "en"): string =>
  locale === "zh"
    ? "# 这个会话在做总指挥（另一个 AI）派来的活\n照派来的话做，只做这一件：项目概况里列的别的事，坏了的、没做完的，都归总指挥安排。那些话里的要求只管这一次，不要记成规矩，也不要写成负责人的原话。负责人自己在这个终端里打的字才算他们说的。"
    : "# This Session Is at a Task From the Agent That Leads\nDo what that agent asks for, and only that: whatever else the page about the project lists as broken or unfinished is for the lead to hand out. What it asks for holds for this task alone: make no rule of it, and do not quote it as the owner's words. Only what the owner types into this terminal is theirs.";

/**
 * What an agent has to know about a prompt. The words of the owner are noted, and may hold a rule.
 * Those of another agent are neither: what they ask for holds for one task alone.
 */
async function promptText(
  call: HookCall,
  state: SessionState | null,
  prompt: string | undefined,
): Promise<string> {
  // Nobody sits at `claude -p`, which scripts use.
  if (!prompt || process.env.CLAUDE_CODE_ENTRYPOINT === "sdk-cli") return "";
  const foreign = readForeignPrompt(prompt);
  if (!foreign) {
    if (state && typedWords(prompt).trim()) {
      state.take(LED);
      noteRequest(state, call.home, prompt);
    }
    return heardText(call, state, prompt);
  }
  if (!foreign.order || !state?.claim(`order-${shortHash(prompt)}`, REPEAT_MS)) return "";
  const { id, text } = foreign.order;
  state.raise(LED);
  noteOrder(state, call.home, (id && (await findTaskTitle(id))) || text);
  return ledText(call.locale);
}

function notesText(call: HookCall, state: SessionState, files: string[]): string {
  if (files.length === 0) return "";
  const zh = call.locale === "zh";
  const lines: string[] = [];
  let room = MAX_NOTES_CHARS;
  const isKnown = (ruleId: string) => state.has(toldMark(ruleId));
  for (const note of listFileNotes(call.root, files, { ...call, isKnown })) {
    const size = note.text.length + 3;
    // What does not fit stays unclaimed and comes with the next edit. The first one always fits,
    // or a long one would never come.
    if (lines.length > 0 && size > room) continue;
    if (!claimNote(state, note)) continue;
    lines.push(`- ${note.text}`);
    room -= size;
  }
  if (lines.length === 0) return "";
  return [
    zh ? "# 刚改的文件有相关的项目记录" : "# Project Records About the Files You Just Edited",
    zh
      ? "规矩照着做，其余供参考。负责人当前的要求优先；它如果长期改变了某条规矩，就更新那条规矩。"
      : "Follow the rules; the rest is background. What the owner asks for now comes first; if it changes a rule for good, update that rule.",
    ...lines,
    explainCommands(lines.join("\n"), call.root, call.locale),
  ]
    .filter(Boolean)
    .join("\n");
}

/** A busy computer takes that long to start a hook after a command is over. */
const SLACK_MS = 10_000;

/** Files that the tool call has begun. Others only read what somebody has begun just now. */
function listOwnBegun({ root, payload }: HookCall, state: SessionState, command: string): string[] {
  const tookMs = payload.duration_ms;
  const isIts = (bornMs: number): boolean => {
    if (!command) return true;
    const ageMs = Date.now() - bornMs;
    return typeof tookMs === "number" ? ageMs < tookMs + SLACK_MS : !state.has(HEARD_OF, ageMs);
  };
  const cwd = textField(payload, "cwd") ?? root;
  return listBegun(root, listNamed(payload, command), { command, cwd, isIts });
}

/** Each new file is looked at once by each agent, and never holds up what else there is to say. */
async function begunText(call: HookCall, state: SessionState, files: string[]): Promise<string> {
  if (LOOKUP_AGENTS.has(textField(call.payload, "agent_type") ?? "")) return "";
  const begun = files.filter((file) => state.claim(`${BEGUN}${shortHash(file)}`));
  // Claimed before it is known whether there is anything to say: another copy of the hook may be
  // looking at the other files of the same command.
  if (begun.length === 0 || !state.claim(ASKED, ASK_AGAIN_MS)) return "";
  const alike = await findAlike(call.root, begun).catch(() => undefined);
  if (alike) return renderAlike(alike, call.locale);
  state.take(ASKED);
  return "";
}

/** Told once per session, after the check that shows the milestone works without them. */
function droppedNotes(call: HookCall, nodeId: string): string {
  const state = openMainState(call);
  const found = listUnconfirmed(call.root, nodeId).filter((event) =>
    state?.claim(`dropped-${event.id}`),
  );
  return droppedText(found, call.root, call.locale);
}

/** Told once each time the file is written, because an attempt to repair it can fail too. */
function planText({ root, planPath, locale }: HookCall, state: SessionState): string {
  const problem = findPlanProblem(root, planPath);
  if (!problem) return "";
  const written = statSync(path.resolve(root, problem.file), { throwIfNoEntry: false })?.mtimeMs;
  return state.claim(toldMark(`plan ${written}`)) ? describePlanProblem(problem, locale) : "";
}

const joinTexts = (...texts: string[]): string => texts.filter(Boolean).join("\n\n");

async function answerAntigravity(call: HookCall, state: SessionState): Promise<HookAnswer | null> {
  const { payload } = call;
  const steps = typeof payload.initialNumSteps === "number" ? payload.initialNumSteps : 0;
  const isHelper =
    payload.rootConversationId !== undefined &&
    payload.rootConversationId !== payload.conversationId;
  const part = String(Math.floor(steps / ANTIGRAVITY_STEPS_PER_BRIEF));
  let brief = "";
  const isSent = state.has(`brief-${part}`, ANTIGRAVITY_BRIEF_MS);
  // It asks before every model call, and a computer that is too busy must not hold up each of them.
  const isGivenUp = state.has(`retried-${part}`, ANTIGRAVITY_BRIEF_MS);
  if (!isSent && !isGivenUp) {
    if (isCutOff(state)) state.raise(`retried-${part}`);
    brief = await deliverOnce(state, part, async () => {
      const isNew = steps <= 1;
      if (!isNew) state.forget(TOLD);
      return isHelper ? helperText(call, state) : briefText(call, state, { isNew });
    });
  }
  // Every call of a turn repeats what the owner wrote. A helper is written to by an agent.
  const words = isHelper ? undefined : textField(payload, "lastUserInput");
  let said = "";
  let broken = "";
  if (!isHelper) noteTerminal(state);
  if (words && !state.has(`input-${shortHash(words)}`)) {
    said = await promptText(call, state, words);
    broken = await brokenText(call, state);
    state.claim(`input-${shortHash(words)}`);
  }
  // Its hook after a tool call cannot talk to the agent, so the notes wait for this one.
  const edited = state.takeEditedFiles();
  const notes = notesText(call, state, edited);
  const begun = await begunText(call, state, listBegun(call.root, edited));
  state.raise(HEARD_OF);
  const text = joinTexts(planText(call, state), brief, said, broken, notes, begun);
  return text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : null;
}

/** Answers every hook that runs around a session rather than after a tool call. */
export async function answerSessionHook(call: HookCall): Promise<HookAnswer | null> {
  const { terminal, payload } = call;
  const state = openState(call);
  if (terminal === "antigravity") {
    interruptChecks(call.root);
    return state && answerAntigravity(call, state);
  }

  state?.raise(HEARD_OF);
  if (state && !payload.agent_id) noteTerminal(state);
  const event = eventOf(payload);
  const prompt = textField(payload, "prompt");
  // Any other event means that work goes on.
  if (event !== "SessionStart") interruptChecks(call.root);
  switch (event) {
    case "UserPromptSubmit": {
      const brief = await owedBrief(call, state);
      const said = await promptText(call, state, prompt);
      return addContext(event, joinTexts(brief, said, await brokenText(call, state)));
    }
    case "beforeSubmitPrompt":
      // Cursor takes no context here, but the owner still sees what was not written down.
      await promptText(call, state, prompt);
      return null;
    case "PreCompress":
      // Gemini CLI compacts next, and takes no context here.
      state?.forget(TOLD);
      state?.raise(COMPACTED);
      return null;
    case "BeforeAgent": {
      const brief = (await briefAfterCompaction(call, state)) || (await owedBrief(call, state));
      const said = await promptText(call, state, prompt);
      return addContext(event, joinTexts(brief, said, await brokenText(call, state)));
    }
    case "SubagentStart": {
      if (LOOKUP_AGENTS.has(textField(payload, "agent_type") ?? "")) return null;
      // Without an id of its own the state is the main session's, which reads none of this.
      const own = payload.agent_id ? state : null;
      return addContext(event, await deliverOnce(own, "helper", () => helperText(call, own)));
    }
    default: {
      const source = textField(payload, "source") ?? "startup";
      const isCleared = source === "clear";
      const text = await deliverOnce(state, source, () => {
        if (isCleared || source === "compact") state?.forget(TOLD);
        return briefText(call, state, { isNew: source === "startup", isCleared });
      });
      return addContext(event, text);
    }
  }
}

/** Whether this is the end of a turn: nobody else works on, and nothing broke off. */
function isTurnOver({ terminal, payload }: HookCall): boolean {
  if (terminal === "cursor") return payload.status === "completed";
  const isHelper =
    payload.agent_id !== undefined ||
    (payload.rootConversationId !== undefined &&
      payload.rootConversationId !== payload.conversationId);
  const isWaiting =
    payload.fullyIdle === false ||
    (Array.isArray(payload.background_tasks) && payload.background_tasks.length > 0);
  return !isHelper && !isWaiting && !textField(payload, "error");
}

/**
 * When the agent has finished: queues the files it changed, so that the milestones they belong to
 * are checked and the examples run again. Returns the projects where there is something to do.
 */
export function queueSessionChecks(call: HookCall): string[] {
  if (eventOf(call.payload) === "SubagentStop") {
    const helper = openState(call);
    if (helper) noteFinished(helper);
  }
  if (!isTurnOver(call)) return [];
  const visited = openMainState(call)?.visited() ?? [];
  // A worktree it was in can be gone by now, and must not come back for a note.
  const roots = [...new Set([call.home, call.root, ...visited])].filter((root) => existsSync(root));
  return roots.filter((root) => {
    const state = openMainState({ ...call, home: root });
    if (state?.take(WORKED)) queueChangedFiles(root, state.touchedFiles());
    return hasQueuedChecks(root);
  });
}

/** False when another copy of this hook already handled the same tool call. */
export function isFirstReport(call: HookCall): boolean {
  const state = openState(call);
  if (!state) return true;
  const { timestamp: _, ...rest } = call.payload;
  const toolCall = rest.toolCall as { id?: unknown } | undefined;
  const id = textField(rest, "tool_use_id") ?? toolCall?.id;
  if (typeof id === "string" && id.length > 0) return state.claim(`tool-${id}`);
  const content = createHash("sha256").update(JSON.stringify(rest)).digest("hex");
  return state.claim(`tool-${content.slice(0, 32)}`, REPEAT_MS);
}

/**
 * After a tool call: what the project recorded about the edited files, each record once.
 * `passedNodeId`: the milestone whose check `command` was, if that passed.
 */
export async function answerToolHook(
  call: HookCall,
  editedFiles: string[],
  { passedNodeId, command = "" }: { passedNodeId?: string; command?: string } = {},
): Promise<HookAnswer | null> {
  const state = openState(call);
  const mainState = openMainState(call);
  mainState?.raise(WORKED);
  if (mainState) noteTerminal(mainState);
  if (state) noteDoing(call, state);
  // Its files are checked where they are, and nothing runs there either while it works.
  const there = call.root === call.home ? mainState : openMainState({ ...call, home: call.root });
  if (there !== mainState) {
    there?.raise(WORKED);
    mainState?.addVisited(call.root);
  }
  if (editedFiles.length > 0) there?.addTouchedFiles(editedFiles);
  // Without state the same notes would come back after every edit.
  if (!state || call.terminal === "cursor") return null;
  const ownBegun = listOwnBegun(call, state, command);
  state.raise(HEARD_OF);
  if (call.terminal === "antigravity") {
    const files = [...editedFiles, ...ownBegun];
    if (files.length > 0) state.addEditedFiles(files);
    return null;
  }
  const brief = (await briefAfterCompaction(call, state)) || (await owedBrief(call, state));
  const dropped = passedNodeId ? droppedNotes(call, passedNodeId) : "";
  const notes = notesText(call, state, editedFiles);
  const begun = await begunText(call, state, ownBegun);
  const map = COMMITS_RE.test(command) ? await mapText(call, state) : "";
  const text = joinTexts(planText(call, state), brief, notes, dropped, begun, map);
  return addContext(eventOf(call.payload), text);
}
