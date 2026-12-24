import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { findNearTop } from "./folderWalk.js";
import { REDACTED, redactSecrets } from "./secretPatterns.js";

/**
 * Secrets this machine can look up (`.env*`, `.npmrc`, this process's environment) are masked by
 * value, so they are caught whatever they look like. Values stay in memory: never log or persist
 * them.
 */

const MIN_LENGTH = 8;
/** A single plain word this short also occurs in normal text (`postgres`, `password`). */
const MIN_PLAIN_WORD_LENGTH = 16;
const MAX_FILE_BYTES = 256 * 1024;
const CACHE_MS = 1_000;
const MIN_PARTIAL = 6;

const ENV_FILE = /^\.(?:env(?:rc|\..*)?|dev\.vars)$/;
const TEMPLATE_FILE = /\.(?:example|sample|template|dist|defaults?)$/i;

const SECRET_NAME =
  /(?:KEYS?|TOKENS?|SECRETS?|PASS(?:WORD|WD|PHRASE)?|(?:^|_)(?:PWD|PW|PAT|SALT|COOKIE|WEBHOOK|CREDENTIALS?))(?=_|\d|$)|(?:^|_)AUTH$/;
/** Ordinary words and settings that would otherwise read as a secret's name. */
const ORDINARY_NAME =
  /(?:MON|TUR|DON|HOC|JOC|WHIS|HOT)KEYS?|(?:BY|COM)PASS|(?:SORT|CACHE|PRIMARY|PARTITION|FOREIGN|ROW|INDEX|OBJECT|LOOKUP|GROUP|ROUTING|IDEMPOTENCY)_KEYS?|(?:MAX|MIN)_(?:[A-Z]+_)*TOKENS?|^(?:OLD)?PWD$/g;
/** Settings about a secret, such as where it is stored or when it expires. */
const DESCRIBES_SECRET =
  /_(?:FILE|PATH|DIR|HOST|PORT|PROVIDER|DOMAIN|TTL|EXPIRY|EXPIRES?(?:_IN|_AT)?|LIFETIME|NAME|TYPE|HEADER|SOCK|ISSUER|AUDIENCE|ENABLED|ALGORITHM|ALGO|REGION|MODE|LIMIT|COUNT|SIZE|LENGTH|BUDGET|TIMEOUT|INTERVAL|VERSION|PREFIX|SUFFIX|METHOD|STRATEGY)$/;
const FILE_PATH = /^(?:\.{0,2}|~)\/[\p{L}\p{N}_./ ()@,-]*$/u;
const FILE_NAME = /^[\p{L}\p{N}_./ -]+\.(?:json|pem|key|crt|cer|p12|pfx|jks|ya?ml|toml|txt)$/iu;
const URL_START = /^[a-z][a-z0-9+.-]*:\/\//i;
const EMBEDDED_SECRETS = [
  /:\/\/[^\s/:@]*:([^\s@/]+)@/g,
  /[?&](?:password|passwd|pwd|token|access_token|api_?key|key|secret|sig|signature)=([^&#\s]+)/gi,
  /(?:^|;)\s*(?:password|pwd|accountkey|sharedaccesskey)\s*=\s*([^;]+)/gi,
];

export interface KnownSecretSource {
  /** Relative to the checkout it was found in. */
  file: string;
  count: number;
}

export interface KnownSecrets {
  mask: (text: string) => string;
  /** For text whose start may be missing: also hides what is left of a secret cut in half. */
  maskCut: (text: string) => string;
  sources: KnownSecretSource[];
  /** How many come from this process's environment. */
  environmentCount: number;
  /** Too short or too ordinary to replace without damaging normal text. */
  weakNames: string[];
  /** Files that could not be read. Never carries file contents. */
  skipped: string[];
}

interface Assignment {
  name: string;
  value: string;
}

/** `KEY=value` lines, including quoted values that span lines. */
export function parseEnvAssignments(source: string): Assignment[] {
  const found: Assignment[] = [];
  const pattern =
    /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*[=:][ \t]*(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\n]*))/gm;
  for (const match of source.replace(/\r\n?/g, "\n").matchAll(pattern)) {
    const [, name = "", double, single, backtick, bare] = match;
    if (double !== undefined) {
      found.push({ name, value: double });
      const expanded = double.replace(/\\n/g, "\n").replace(/\\(["\\$])/g, "$1");
      if (expanded !== double) found.push({ name, value: expanded });
    } else {
      found.push({ name, value: single ?? backtick ?? (bare ?? "").replace(/\s+#.*$/, "").trim() });
    }
  }
  return found;
}

function decodeBase64(value: string): string {
  return Buffer.from(value, "base64").toString("utf8");
}

function parseNpmrc(source: string): Assignment[] {
  const found: Assignment[] = [];
  for (const line of source.split(/\r?\n/)) {
    const match = /^\s*(?:\/\/[^\s=]+:)?(_authToken|_auth|_password)\s*=\s*"?([^"\s]+)"?/.exec(
      line,
    );
    if (!match) continue;
    const [, kind = "", value = ""] = match;
    if (value.includes("${")) continue;
    found.push({ name: "NPM_TOKEN", value });
    if (kind === "_password") found.push({ name: "NPM_PASSWORD", value: decodeBase64(value) });
    if (kind === "_auth") {
      const password = decodeBase64(value).split(":").slice(1).join(":");
      if (password) found.push({ name: "NPM_PASSWORD", value: password });
    }
  }
  return found;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function secretValues({ name, value }: Assignment): string[] {
  if (value.startsWith("{")) {
    try {
      // Service account keys are often stored as one JSON value.
      return Object.entries(JSON.parse(value) as Record<string, unknown>).flatMap(([key, item]) =>
        typeof item === "string" ? secretValues({ name: key, value: item }) : [],
      );
    } catch {
      // Not JSON: a password may start with a brace.
    }
  }
  const embedded = EMBEDDED_SECRETS.flatMap((pattern) => [...value.matchAll(pattern)])
    .map((match) => match[1] ?? "")
    .filter((part) => !/^\$\{?\w+\}?$/.test(part))
    .flatMap((part) => [part, safeDecode(part)]);
  const upper = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[.-]/g, "_")
    .toUpperCase();
  if (!SECRET_NAME.test(upper.replace(ORDINARY_NAME, "")) || DESCRIBES_SECRET.test(upper)) {
    return embedded;
  }
  if (/^\$\{?\w+\}?$/.test(value) || /^(?:true|false|null|undefined)?$/i.test(value)) {
    return embedded;
  }
  if (FILE_NAME.test(value) || (path.isAbsolute(value) && existsSync(value))) return embedded;
  if (FILE_PATH.test(value) && !/[A-Za-z0-9]{20,}/.test(value)) return embedded;
  if (URL_START.test(value) && !upper.includes("WEBHOOK")) return embedded;
  return [...embedded, value];
}

function isWeak(value: string): boolean {
  if (value.length < MIN_LENGTH) return true;
  return value.length < MIN_PLAIN_WORD_LENGTH && /^(?:[A-Za-z]?[a-z]+|[A-Z]+)$/.test(value);
}

/** The ways one value shows up in logs, JSON and URLs. */
export function writtenForms(value: string): string[] {
  const base64 = Buffer.from(value, "utf8").toString("base64");
  const bare = base64.replace(/=+$/, "");
  const forms = [
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    encodeURIComponent(value).replace(/%20/g, "+"),
    base64,
    bare,
    bare.replace(/\+/g, "-").replace(/\//g, "_"),
  ];
  // Text is flattened or cut line by line in many places, so each line must be known too.
  const lines = value.split("\n").map((line) => line.trim());
  if (lines.length > 1) {
    forms.push(...lines.filter((line) => line.length >= MIN_LENGTH && !line.startsWith("-----")));
  }
  return forms;
}

function listSecretFiles(top: string): string[] {
  return findNearTop(
    top,
    (entry) =>
      !entry.isDirectory() &&
      (entry.name === ".npmrc" || (ENV_FILE.test(entry.name) && !TEMPLATE_FILE.test(entry.name))),
  );
}

/** Undefined for a file that cannot be read, or that is no plain file of a sensible size. */
function readSecretFile(file: string): string | undefined {
  try {
    const info = statSync(file);
    // Password managers can expose `.env` as a pipe; reading it would block or prompt.
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return undefined;
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

const checkoutCache = new Map<string, string[]>();

/** This checkout and the main one: `.env` is ignored by git, so a new worktree rarely has it. */
function listCheckouts(root: string): string[] {
  const cached = checkoutCache.get(root);
  if (cached) return cached;
  let checkouts = [root];
  try {
    const [top = "", common = ""] = execFileSync(
      "git",
      ["rev-parse", "--show-toplevel", "--git-common-dir"],
      { cwd: root, encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] },
    ).split("\n");
    const commonDir = path.resolve(root, common);
    const main = path.basename(commonDir) === ".git" ? [path.dirname(commonDir)] : [];
    checkouts = [...new Set([top || root, root, ...main])];
    checkoutCache.set(root, checkouts);
  } catch {
    // Not a git repository (yet), so the answer may change.
  }
  return checkouts;
}

/** `.env.local` is there to override `.env`; any other is for a special occasion. */
function envFileRank(file: string): number {
  const usual = [".env.local", ".env"].indexOf(path.basename(file));
  return usual < 0 ? 2 : usual;
}

/** What the `.env*` files set `name` to. The nearest to the project folder decides. */
export function findEnvValue(root: string, name: string): string | undefined {
  const depthOf = (file: string) => file.split(path.sep).length;
  for (const folder of new Set([root, ...listCheckouts(root)])) {
    const files = listSecretFiles(folder)
      .filter((file) => path.basename(file) !== ".npmrc")
      .sort((a, b) => depthOf(a) - depthOf(b) || envFileRank(a) - envFileRank(b));
    for (const file of files) {
      const lines = parseEnvAssignments(readSecretFile(file) ?? "");
      const last = lines.filter((line) => line.name === name).at(-1);
      if (last) return last.value;
    }
  }
  return undefined;
}

function collect(root: string): KnownSecrets {
  const strong = new Set<string>();
  const weakNames = new Set<string>();
  const skipped = new Set<string>();
  const sources: KnownSecretSource[] = [];
  const seenFiles = new Set<string>();

  for (const checkout of listCheckouts(root)) {
    for (const file of listSecretFiles(checkout)) {
      if (seenFiles.has(file)) continue;
      seenFiles.add(file);
      const label = path.relative(checkout, file);
      const source = readSecretFile(file);
      if (source === undefined) {
        skipped.add(label);
        continue;
      }
      const isNpmrc = path.basename(file) === ".npmrc";
      const fromFile = new Set<string>();
      for (const item of isNpmrc ? parseNpmrc(source) : parseEnvAssignments(source)) {
        for (const value of secretValues(item)) {
          if (value.length === 0) continue;
          if (isWeak(value)) weakNames.add(item.name);
          else fromFile.add(value);
        }
      }
      for (const value of fromFile) strong.add(value);
      if (fromFile.size > 0) sources.push({ file: label, count: fromFile.size });
    }
  }

  const fromEnvironment = new Set(
    Object.entries(process.env)
      .flatMap(([name, value]) => secretValues({ name, value: value ?? "" }))
      .filter((value) => !isWeak(value)),
  );
  for (const value of fromEnvironment) strong.add(value);

  const forms = [...new Set([...strong].flatMap(writtenForms))]
    .filter((form) => form.length >= MIN_LENGTH)
    .sort((a, b) => b.length - a.length);

  const mask = (text: string): string => {
    let out = text;
    for (const form of forms) if (out.includes(form)) out = out.split(form).join(REDACTED);
    return out;
  };

  const dropPartialStart = (text: string): string => {
    for (const form of forms) {
      for (let size = Math.min(form.length - 1, text.length); size >= MIN_PARTIAL; size--) {
        if (text.startsWith(form.slice(-size))) return REDACTED + text.slice(size);
      }
    }
    return text;
  };

  return {
    mask,
    maskCut: (text) => mask(dropPartialStart(text)),
    sources,
    environmentCount: fromEnvironment.size,
    weakNames: [...weakNames],
    skipped: [...skipped],
  };
}

const cache = new Map<string, { at: number; secrets: KnownSecrets }>();

export function loadKnownSecrets(root: string): KnownSecrets {
  const key = path.resolve(root);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.secrets;
  const secrets = collect(key);
  cache.set(key, { at: Date.now(), secrets });
  return secrets;
}

export function maskKnownSecrets(root: string, text: string): string {
  return loadKnownSecrets(root).mask(text);
}

/** The end of what a command printed, masked before it is cut to `maxBytes`. */
export function maskOutputTail(root: string, text: string, maxBytes: number): string {
  const known = loadKnownSecrets(root).maskCut(text);
  const bytes = Buffer.from(redactSecrets(known.slice(-maxBytes * 4)), "utf8");
  let start = Math.max(0, bytes.length - maxBytes);
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
  return bytes.toString("utf8", start);
}

/** Masks every string value of a JSON-like structure; keys and other types are left alone. */
export function maskKnownSecretsDeep<T>(root: string, data: T): T {
  const { mask } = loadKnownSecrets(root);
  const visit = (value: unknown): unknown => {
    if (typeof value === "string") return mask(value);
    if (Array.isArray(value)) return value.map(visit);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, visit(item)]));
    }
    return value;
  };
  return visit(data) as T;
}
