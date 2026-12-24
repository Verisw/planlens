import { once } from "node:events";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { checkEnv } from "./checkTurn.js";
import { type CodeState, hashCovered, identifySetup, readCode } from "./codeHash.js";
import {
  type CommandCheck,
  compare,
  DEFAULT_TIMEOUT_SEC,
  type ExampleCheck,
  findReason,
  type HttpCheck,
  type HttpRequest,
  listVariables,
  plain,
  type Seen,
  withoutStack,
} from "./exampleCheck.js";
import {
  type ExampleRecord,
  type ExampleRun,
  isAboutCode,
  loadResults,
  noteAsked,
  recordRun,
  resultKey,
  type Trouble,
  tidy,
  updateResult,
} from "./exampleResults.js";
import { type Example, isHidden } from "./examples.js";
import type { ExampleEvent } from "./journal.js";
import { findEnvValue, maskOutputTail } from "./knownSecrets.js";
import { hasPassedHere, listMissing, notePass } from "./passNotes.js";
import { realFolder } from "./projectRoot.js";
import { isAgentAtWork } from "./sessionState.js";
import { runShell } from "./shellCommand.js";

const PREPARE_LIMIT_MS = 5 * 60_000;
/** A service gets as long as the example says, but never less than this to start. */
const MIN_START_MS = 30_000;
const POLL_MS = 50;
/** How long to watch, while nothing runs, whether a file changes without the example. */
const WATCH_MS = 1_000;
const MAX_OUTPUT_MB = 8;
/** What is kept of steps whose output is not compared. */
const MAX_LOG = 32 * 1024;
const MAX_SHOWN = 4_096;
const MAX_REASON = 500;
const MAX_ERRORS = 1_000;
const MAX_NAMES = 10;

/** One wording of an example that is to be run. */
export interface ExampleItem {
  example: Example;
  version: ExampleEvent;
  /** It does not guard what is checked out here, but may do so once it passes. */
  isTrial?: true;
}

export interface ExampleResult extends ExampleItem {
  /** What is known now, and what the run means. */
  record: ExampleRecord;
  /** This run as it was judged. Missing when it was stopped, or when its turn did not come. */
  run?: ExampleRun;
  /** What came out when a first pass was run again and did not pass: it cannot run twice. */
  repeat?: ExampleRun;
}

/** What a run left behind. Trouble without a detail is explained by the end of `stderr`. */
interface Found extends Seen {
  trouble?: Trouble;
}

interface Surroundings {
  root: string;
  env: NodeJS.ProcessEnv;
  stop?: AbortSignal;
}

/** Tools print less when these tell them that an AI agent runs them. */
const AGENT_VARIABLE =
  /^(?:CLAUDECODE|(?:CLAUDE_CODE|CODEX|CURSOR|ANTIGRAVITY)_.*|GEMINI_CLI|(?:AI_)?AGENT|REPL_ID)$/;

function envFor(root: string, tmp: string, check: ExampleCheck): NodeJS.ProcessEnv {
  const own = Object.fromEntries(
    Object.entries(checkEnv(root)).filter(([name]) => !AGENT_VARIABLE.test(name)),
  );
  // Secrets are written as `$NAME`, and their values are mostly in a file no shell reads.
  const names = listVariables(check).map(({ name }) => name);
  const fromFiles = names.flatMap((name) => {
    const value = own[name] === undefined ? findEnvValue(root, name) : undefined;
    return value === undefined ? [] : [[name, value]];
  });
  return {
    ...own,
    ...Object.fromEntries(fromFiles),
    PLANLENS_TMP: tmp,
    NO_COLOR: "1",
    FORCE_COLOR: "0",
  };
}

/** Takes in output up to the limit. A part of it must never be taken for the whole. */
function collectOutput() {
  const output = {
    text: "",
    isTooLarge: false,
    add: (text: string): void => {
      output.isTooLarge ||= output.text.length + text.length > MAX_OUTPUT_MB * 1024 * 1024;
      if (!output.isTooLarge) output.text += text;
    },
  };
  return output;
}

const TOO_LARGE: Trouble = { kind: "output-too-large", detail: `${MAX_OUTPUT_MB} MB` };

async function runCommand(
  { run, input, timeoutSec = DEFAULT_TIMEOUT_SEC, expect }: CommandCheck,
  { root, env, stop }: Surroundings,
): Promise<Found> {
  const [out, err] = [collectOutput(), collectOutput()];
  const { exitCode, stopped } = await runShell(run, {
    cwd: root,
    env,
    input,
    timeoutMs: timeoutSec * 1_000,
    signal: stop,
    onStdout: out.add,
    onStderr: err.add,
  });
  const seen = { exitCode, output: out.text, stderr: err.text };
  // Before the size: a command that prints without end is one that does not end.
  if (stopped === "timeout") {
    return { ...seen, trouble: { kind: "timeout", detail: String(timeoutSec) } };
  }
  if (out.isTooLarge || err.isTooLarge) return { ...seen, trouble: TOO_LARGE };
  const isMissing = (exitCode === 126 || exitCode === 127) && exitCode !== expect.exitCode;
  return isMissing ? { ...seen, trouble: { kind: "not-found" } } : seen;
}

/** A port nobody uses, or the code of the error when listening is not allowed here. */
const findFreePort = (): Promise<number | string> =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? error.message));
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

/** A service that listens on `localhost` has only one of the two. */
const ADDRESSES = ["127.0.0.1", "::1"];

const accepts = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const answer = (isOpen: boolean) => {
      socket.destroy();
      resolve(isOpen);
    };
    socket.on("connect", () => answer(true)).on("error", () => answer(false));
  });

async function findAddress(port: number): Promise<string | undefined> {
  const isOpen = await Promise.all(ADDRESSES.map((host) => accepts(host, port)));
  return ADDRESSES.find((_, i) => isOpen[i]);
}

/** Keeps the end of what a step prints. */
function collectLog() {
  const log = {
    text: "",
    add: (text: string): void => {
      log.text = (log.text + text).slice(-MAX_LOG);
    },
  };
  return log;
}

function startService(cmd: string, { root, env, stop }: Surroundings) {
  const log = collectLog();
  const ending = new AbortController();
  const end = () => ending.abort();
  let isRunning = true;
  stop?.addEventListener("abort", end, { once: true });
  if (stop?.aborted) end();
  // Without `wait`, one that was put into the background would count as ended at once.
  const ended = runShell(`${cmd}\nwait`, {
    cwd: root,
    env,
    signal: ending.signal,
    onStdout: log.add,
    onStderr: log.add,
  }).then(() => {
    isRunning = false;
  });
  return {
    log,
    /** Where it accepts connections, as soon as it does. */
    async waitForAddress(port: number, limitMs: number): Promise<string | undefined> {
      const deadline = Date.now() + limitMs;
      while (isRunning && Date.now() < deadline) {
        const address = await findAddress(port);
        // If it has ended by now, somebody else has taken the port.
        if (address) return isRunning ? address : undefined;
        await delay(POLL_MS);
      }
      return undefined;
    },
    /** Resolves when nothing it started runs any more. */
    async end(): Promise<void> {
      stop?.removeEventListener("abort", end);
      end();
      await ended;
    },
  };
}

/** `$NAME` stands for a value that must not be written down, `$$` for a dollar sign. */
const VARIABLE = /\$(?:\$|(_*[A-Z][A-Z0-9_]*)(?![A-Za-z0-9_]))/g;
/** What a request line cannot hold. What is encoded already stays as it is. */
const UNSENDABLE = /%(?![0-9A-Fa-f]{2})|[^\w\-.~:/?[\]@!$&'()*+,;=%]+/g;

const percentEncode = (text: string): string =>
  Array.from(Buffer.from(text), (byte) => `%${byte.toString(16).padStart(2, "0")}`)
    .join("")
    .toUpperCase();

/** The request as it is sent, and the names in it that have no value. */
function fillIn(
  { method, path: target, headers = {}, body }: HttpRequest,
  lookUp: (name: string) => string | undefined,
): { options: http.RequestOptions; data: Buffer | undefined; missing: string[] } {
  const missing = new Set<string>();
  const fill = (text: string, write = (value: string) => value): string =>
    text.replace(VARIABLE, (_match, name?: string) => {
      if (name === undefined) return "$";
      const value = lookUp(name);
      if (value === undefined) missing.add(name);
      return write(value ?? "");
    });
  const fillStrings = (_key: string, item: unknown) =>
    typeof item === "string" ? fill(item) : item;

  const isText = typeof body === "string" || body === undefined;
  const text = isText ? fill(body ?? "") : JSON.stringify(body, fillStrings);
  // As bytes: together with a string, Node would encode the headers a second time.
  const data = body === undefined ? undefined : Buffer.from(text);
  const given = Object.entries(headers).map(([name, value]) => [
    name,
    // Node takes one character for one byte, and refuses those that need more.
    Buffer.from(fill(value)).toString("latin1"),
  ]);
  const options = {
    method,
    path: fill(target.replace(UNSENDABLE, percentEncode), (value) =>
      value.replace(/[^\w\-.~]+/g, percentEncode),
    ),
    headers: {
      ...(isText ? {} : { "Content-Type": "application/json" }),
      // Without it, Node sends the body of a DELETE in a way that no server understands.
      ...(data ? { "Content-Length": data.length } : {}),
      ...Object.fromEntries(given),
    },
  };
  return { options, data, missing: [...missing] };
}

/** One request and its answer. Without a status, no complete answer came. */
async function send(
  options: http.RequestOptions,
  data: Buffer | undefined,
  limitSec: number,
): Promise<Found> {
  const body = collectOutput();
  let isLate = false;
  let limit: NodeJS.Timeout | undefined;
  try {
    const request = http.request({ ...options, agent: false });
    // It can still fail while the answer is being read, which is noticed there.
    request.on("error", () => undefined);
    limit = setTimeout(() => {
      isLate = true;
      request.destroy();
    }, limitSec * 1_000);
    request.end(data);
    const [response] = (await once(request, "response")) as [http.IncomingMessage];
    for await (const part of response.setEncoding("utf8")) body.add(part as string);
    const { statusCode: status } = response;
    return { status, output: body.text, ...(body.isTooLarge ? { trouble: TOO_LARGE } : {}) };
  } catch (error) {
    if (!isLate) return { output: body.text || String(error) };
    return { output: body.text, trouble: { kind: "timeout", detail: String(limitSec) } };
  } finally {
    clearTimeout(limit);
  }
}

const blockedBy = (kind: Trouble["kind"], detail: string): Found => ({
  output: "",
  trouble: { kind, detail },
});

/** A service may open more ports than the one it is asked at, for example for its metrics. */
const PORT_TAKEN = /EADDRINUSE|address already in use|port \d+ (?:is|was) already in use/i;

/** The port a service could not have, if that is why it ended. */
function findPortInLog(log: string): string | undefined {
  const line = log.split("\n").find((text) => PORT_TAKEN.test(text));
  return line && (/(?::|port )(\d{2,5})\b/i.exec(line)?.[1] ?? "");
}

async function findTakenPort(check: ExampleCheck): Promise<Found | undefined> {
  const port = "serve" in check ? check.port : undefined;
  const isTaken = port !== undefined && (await findAddress(port)) !== undefined;
  return isTaken ? blockedBy("port-in-use", String(port)) : undefined;
}

async function askService(
  { serve, port: fixedPort, request, timeoutSec = DEFAULT_TIMEOUT_SEC }: HttpCheck,
  { root, env, stop }: Surroundings,
): Promise<Found> {
  const freePort = await findFreePort();
  if (typeof freePort === "string") return blockedBy("no-network", freePort);
  const port = fixedPort ?? freePort;
  // Not by listening on it: macOS allows that although somebody else has the port.
  if (await findAddress(port)) return blockedBy("port-in-use", String(port));
  const ownEnv: NodeJS.ProcessEnv = { ...env, PORT: String(port) };
  const { options, data, missing } = fillIn(
    request,
    (name) => ownEnv[name] ?? findEnvValue(root, name),
  );
  if (missing.length > 0) return blockedBy("missing-variable", missing.join(", "));

  const service = startService(serve, { root, env: ownEnv, stop });
  let answer: Found | undefined;
  try {
    const host = await service.waitForAddress(port, Math.max(MIN_START_MS, timeoutSec * 1_000));
    const headers = { Host: `localhost:${port}`, ...options.headers };
    if (host) answer = await send({ ...options, host, port, headers }, data, timeoutSec);
  } finally {
    await service.end();
  }
  // Nothing of ours runs any more: whoever answers now may have answered before.
  if (await findAddress(port)) return blockedBy("port-in-use", String(port));
  const stderr = service.log.text;
  if (answer) return { ...answer, stderr };
  const taken = findPortInLog(stderr);
  if (taken !== undefined) return blockedBy("port-in-use", taken || String(port));
  return { output: "", stderr, trouble: { kind: "start" } };
}

/** What the examples of one call share. */
interface Round {
  root: string;
  stop?: AbortSignal;
  /** Told when `stop` comes while a step runs that has to be finished first. */
  onWait?: () => void;
  /** The agent that is at work started this and waits for it, so it changes nothing meanwhile. */
  isAgentWaiting: boolean;
  /** The code as it was last seen. */
  code?: CodeState;
  /** The `prepare` that was done last, with the code it was done for. */
  prepared?: { cmd: string; codeId: string };
}

/** Undefined when everything is ready to run. */
async function prepare(
  round: Round,
  cmd: string,
  env: NodeJS.ProcessEnv,
): Promise<Found | undefined> {
  const { root, prepared, stop, onWait } = round;
  const codeId = round.code?.id;
  if (codeId !== undefined && prepared?.cmd === cmd && prepared.codeId === codeId) return undefined;
  // Another one may overwrite what the last one made.
  round.prepared = undefined;
  const log = collectLog();
  if (onWait) stop?.addEventListener("abort", onWait, { once: true });
  // Without the signal, because half a build would break whatever runs next.
  const { exitCode, stopped } = await runShell(cmd, {
    cwd: root,
    env,
    timeoutMs: PREPARE_LIMIT_MS,
    onStdout: log.add,
    onStderr: log.add,
  });
  if (onWait) stop?.removeEventListener("abort", onWait);
  // What it printed until then does not tell that it took too long.
  if (stopped) log.add(`\n(> ${PREPARE_LIMIT_MS / 1_000} s)`);
  round.code = await readCode(root);
  if (exitCode !== 0) return { output: "", stderr: log.text, trouble: { kind: "prepare" } };
  // What it put into the temporary folder is gone after this run.
  const isLasting = (await readdir(env.PLANLENS_TMP!).catch(() => [""])).length === 0;
  if (codeId !== undefined && codeId === round.code?.id && isLasting) {
    round.prepared = { cmd, codeId };
  }
  return undefined;
}

/** Compares, and only then hides secrets and cuts. */
function toRun(
  root: string,
  { check, paths }: ExampleEvent,
  { trouble, ...seen }: Found,
  { code, durationMs }: { code: CodeState | undefined; durationMs: number },
): ExampleRun {
  const difference = trouble ? null : compare(check, seen);
  const { exitCode = 0, output, stderr = "" } = seen;
  const isPassed = !trouble && !difference;
  // The error output explains a failure, and it may be what the example is about.
  const shown = isPassed && !check.expect.stderr ? [output] : [output, stderr];
  const endOf = (text: string, max: number) => maskOutputTail(root, plain(text), max);
  const explain = ({ kind, detail = withoutStack(stderr) }: Trouble) => ({
    trouble: { kind, detail: endOf(detail, MAX_REASON) },
  });
  const isCrash = difference && exitCode !== 0 && exitCode !== (check.expect.exitCode ?? 0);
  const crash = isCrash ? findReason(stderr, output) : undefined;
  const errors = shown.includes(stderr) ? "" : plain(stderr).trim();
  return tidy(root, {
    outcome: trouble ? "cannot-run" : isPassed ? "passed" : "failed",
    at: new Date().toISOString(),
    durationMs,
    ...(code ? { codeId: code.id, ownId: hashCovered(code, paths) } : {}),
    ...(crash ? { crash } : {}),
    ...(difference ? { difference } : {}),
    ...(trouble ? explain(trouble) : {}),
    output: endOf(shown.filter(Boolean).join("\n"), MAX_SHOWN),
    ...(errors ? { errors: endOf(errors, MAX_ERRORS) } : {}),
  });
}

interface Changes {
  /** Files that are different, new or gone. */
  files: string[];
  /** Those that were not there before. */
  added: string[];
}

function listChanges(
  before: ReadonlyMap<string, string> | undefined,
  after: ReadonlyMap<string, string> | undefined,
): Changes {
  if (!before || !after) return { files: [], added: [] };
  const all = new Set([...before.keys(), ...after.keys()]);
  // SQLite writes the last one for everybody who opens a database, also only to read it.
  const files = [...all].filter(
    (file) => before.get(file) !== after.get(file) && !file.endsWith("-shm"),
  );
  return { files, added: files.filter((file) => !before.has(file)) };
}

/** Files both tries changed, also when they get a new name every time. */
function changedByBoth(first: Changes, second: Changes): string[] {
  const placeOf = (file: string) => path.join(path.dirname(file), `*${path.extname(file)}`);
  const places = new Set(first.added.map(placeOf));
  return second.files.filter(
    (file) =>
      first.files.includes(file) || (second.added.includes(file) && places.has(placeOf(file))),
  );
}

interface Attempt {
  run: ExampleRun;
  /** What it ran on. */
  code: CodeState | undefined;
  /** Ignored files, as they were changed after `prepare`. */
  touched: Changes;
  /** Project files. */
  written: Changes;
}

/** From `prepare` to the look at the code afterwards. Undefined when it was stopped. */
async function attempt(round: Round, version: ExampleEvent): Promise<Attempt | undefined> {
  const { root, stop } = round;
  const { check } = version;
  if (stop?.aborted) return undefined;
  round.code ??= await readCode(root);
  const before = round.code;
  const tmp = realFolder(await mkdtemp(path.join(os.tmpdir(), "planlens-example-")));
  const surroundings = { root, env: envFor(root, tmp, check), stop };
  try {
    const startMs = Date.now();
    // Known before `prepare`, which may take minutes.
    let found = await findTakenPort(check);
    if (!found && check.prepare) found = await prepare(round, check.prepare, surroundings.env);
    if (stop?.aborted) return undefined;
    const ready = round.code;
    if (!found) {
      found = await ("serve" in check
        ? askService(check, surroundings)
        : runCommand(check, surroundings));
      if (stop?.aborted) return undefined;
      round.code = await readCode(root);
    }
    // The folder has another name every time, which no expectation could hold.
    const nameFolder = (text = "") => text.split(tmp).join("$PLANLENS_TMP");
    const { output, stderr } = found;
    const named = { ...found, output: nameFolder(output), stderr: nameFolder(stderr) };
    const durationMs = Date.now() - startMs;
    return {
      run: toRun(root, version, named, { code: before, durationMs }),
      code: before,
      touched: listChanges(ready?.ignored, round.code?.ignored),
      written: listChanges(before?.files, round.code?.files),
    };
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Runs it, and once more when the project changed meanwhile: somebody may be working on it, and the
 * second result is about the code as it is now. Undefined when it was stopped.
 */
async function runOnSettledCode(
  round: Round,
  version: ExampleEvent,
): Promise<Attempt[] | undefined> {
  const first = await attempt(round, version);
  if (!first || first.written.files.length === 0) return first && [first];
  const second = await attempt(round, version);
  return second && [first, second];
}

/** What of these files does not change while nothing runs: a server or an editor may write them. */
async function withoutRestless(round: Round, files: string[]): Promise<string[]> {
  const { code, root, stop } = round;
  if (files.length === 0) return [];
  await delay(WATCH_MS, undefined, { signal: stop }).catch(() => undefined);
  round.code = await readCode(root);
  const restless = [
    ...listChanges(code?.files, round.code?.files).files,
    ...listChanges(code?.ignored, round.code?.ignored).files,
  ];
  return stop?.aborted ? [] : files.filter((file) => !restless.includes(file));
}

/** A run that says nothing about the code, because of what happened to the project meanwhile. */
function blockedRun({ root, isAgentWaiting }: Round, run: ExampleRun, files: string[]): ExampleRun {
  const { crash, difference, errors, ...rest } = run;
  const isSomebodyElse = !isAgentWaiting && isAgentAtWork(root);
  const trouble: Trouble = {
    kind: isSomebodyElse ? "code-changing" : "writes-project",
    detail: files.slice(0, MAX_NAMES).join(", "),
  };
  return tidy(root, { ...rest, outcome: "cannot-run", trouble });
}

interface Verdict {
  run: ExampleRun;
  /** What it passed on. */
  code?: CodeState;
  /** Ignored files it changes. */
  touched: string[];
  /** Project files it changes. */
  written: string[];
  isUnstable?: true;
  isRepeatable?: boolean;
  repeat?: ExampleRun;
}

/** What a second run on the same code tells about the first. */
function compareRuns(
  first: ExampleRun,
  second: ExampleRun,
  { isAsked, usedToPass }: { isAsked: boolean; usedToPass: boolean },
): Omit<Verdict, "touched" | "written" | "code"> {
  const passesAgain = second.outcome === "passed";
  // On other code, or with something in the way, it tells nothing.
  const isTelling = isAboutCode(second) && second.codeId === first.codeId;
  if (first.outcome === "passed") {
    return {
      run: first,
      ...(isTelling ? { isRepeatable: passesAgain } : {}),
      ...(isTelling && !passesAgain ? { repeat: second } : {}),
    };
  }
  if (isTelling && !passesAgain && usedToPass) return { run: { ...second, isSameCode: true } };
  if (isAsked) return { run: first };
  return { run: second, ...(passesAgain ? { isUnstable: true } : {}) };
}

/** Runs it as often as it takes to know what to record. Undefined when it was stopped. */
async function judge(
  round: Round,
  version: ExampleEvent,
  known: ExampleRecord,
  isAsked: boolean,
): Promise<Verdict | undefined> {
  const tries = await runOnSettledCode(round, version);
  if (!tries) return undefined;
  const { run, touched } = tries.at(-1)!;
  const { lastPass, isRepeatable, touches = [] } = known;
  const isTouchedBefore = (file: string) => touches.includes(file);
  const usedToPass =
    isRepeatable === true && run.codeId !== undefined && lastPass?.codeId === run.codeId;
  // Whoever asked has the answer already, but a failure nobody watched may be chance.
  const isInDoubt =
    run.outcome === "passed"
      ? (isAsked && isRepeatable !== true) || !touched.files.every(isTouchedBefore)
      : isAboutCode(run) && (!isAsked || usedToPass);

  let verdict: Omit<Verdict, "touched" | "written" | "code"> = { run };
  if (isInDoubt) {
    const more = await runOnSettledCode(round, version);
    if (!more) {
      return isAsked ? { run, code: tries.at(-1)!.code, touched: [], written: [] } : undefined;
    }
    tries.push(...more);
    verdict = compareRuns(run, more.at(-1)!.run, { isAsked, usedToPass });
  }
  const { code } = tries.find((attempt) => attempt.run === verdict.run) ?? {};
  const [last, before] = [tries.at(-1)!, tries.at(-2)];
  if (!before) return { run, code, touched: touched.files.filter(isTouchedBefore), written: [] };
  // A second try that fails may have ended before it wrote anything.
  const isCutShort = before.run.outcome === "passed" && last.run.outcome !== "passed";
  const changed = {
    touched: isCutShort ? before.touched.files : changedByBoth(before.touched, last.touched),
    written: changedByBoth(before.written, last.written),
  };
  const own = await withoutRestless(round, [...changed.touched, ...changed.written]);
  const files = {
    touched: changed.touched.filter((file) => own.includes(file)),
    written: changed.written.filter((file) => own.includes(file)),
  };
  if (files.written.length === 0) return { ...verdict, code, ...files };
  return { ...files, run: blockedRun(round, last.run, files.written) };
}

/** Where something is missing that was there wherever it passed, no code is to blame. */
function withoutBlame(root: string, version: ExampleEvent, run: ExampleRun): ExampleRun {
  if (!isAboutCode(run)) return run;
  const { difference, crash, trouble, ...rest } = run;
  const text = JSON.stringify([version.check, run.output, trouble?.detail]);
  const names = listMissing(root, resultKey(version), text);
  if (names.length === 0) return run;
  return tidy(root, { ...rest, outcome: "cannot-run", trouble: { kind: "not-set-up", names } });
}

async function runItem(round: Round, item: ExampleItem, isAsked: boolean): Promise<ExampleResult> {
  const { root } = round;
  const { version } = item;
  const key = resultKey(version);
  const known = loadResults(root).get(key) ?? {};
  if (isHidden(version)) {
    const at = new Date().toISOString();
    const trouble: Trouble = { kind: "holds-secret" };
    const run = { outcome: "cannot-run" as const, at, durationMs: 0, trouble, output: "" };
    return { ...item, record: known, run };
  }
  const verdict = await judge(round, version, known, isAsked);
  if (!verdict) return { ...item, record: known };
  if (isAsked) noteAsked(root, version);

  const { code, touched, written, isUnstable, isRepeatable, repeat } = verdict;
  const isPassed = verdict.run.outcome === "passed";
  const hasPassed = isPassed || known.lastPass !== undefined || hasPassedHere(root, key);
  const run = hasPassed ? verdict.run : withoutBlame(root, version, verdict.run);
  const isMine = run.trouble?.kind !== "code-changing";
  // A run that failed may have ended before it wrote anything.
  const namesOf = (seen: string[], before: string[] = []) => {
    const files = [...new Set([...seen, ...(isPassed ? [] : before)])];
    return files.length > 0 ? files.slice(0, MAX_NAMES) : undefined;
  };
  const isMiss = item.isTrial && !isPassed && isAboutCode(run);
  const { codeId, ownId } = run;
  const record = updateResult(root, key, (before) => ({
    ...(isMiss ? { ...before, tried: { codeId, ownId } } : recordRun(before, run, { isAsked })),
    ...(isUnstable ? { isUnstable } : {}),
    ...(isRepeatable === undefined ? {} : { isRepeatable }),
    setupId: hasPassed || isMiss || !round.code ? undefined : identifySetup(round.code),
    touches: namesOf(touched, before.touches),
    writes: namesOf(isMine ? written : [], before.writes),
  }));
  if (isPassed && code) await notePass(root, [key], code);
  // There, trouble counts as a failure when it came with a change of the code.
  const judged = record.last?.at === run.at ? record.last : run;
  return { ...item, record, run: judged, ...(repeat ? { repeat } : {}) };
}

/**
 * Runs examples one after the other and stores each result. The caller holds the check turn. The
 * answer has one entry for each of them, in the same order, also for those that did not run.
 */
export async function runExamples(
  root: string,
  examples: ExampleItem[],
  options: {
    /** A person or an agent asked for this run, as opposed to the background. */
    isAsked: boolean;
    /** The agent at work typed the command, and does nothing else until it is done. */
    isAgentWaiting?: boolean;
    stop?: AbortSignal;
    onWait?: () => void;
    /** No new example starts after this long; the rest stays due. */
    budgetMs?: number;
    onStart?: (item: ExampleItem) => void;
    onEnd?: (result: ExampleResult) => Promise<void> | void;
  },
): Promise<ExampleResult[]> {
  const { isAsked, stop, budgetMs = Number.POSITIVE_INFINITY, onStart, onEnd } = options;
  const { isAgentWaiting = false, onWait } = options;
  const startMs = Date.now();
  const round: Round = { root, stop, onWait, isAgentWaiting };
  const results: ExampleResult[] = [];
  for (const item of examples) {
    if (stop?.aborted || Date.now() - startMs >= budgetMs) {
      results.push({ ...item, record: loadResults(root).get(resultKey(item.version)) ?? {} });
      continue;
    }
    onStart?.(item);
    const result = await runItem(round, item, isAsked);
    results.push(result);
    await onEnd?.(result);
  }
  return results;
}
