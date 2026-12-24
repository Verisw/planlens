export const REDACTED = "[redacted]";

/** Shapes only a credential has, so they are hidden wherever they appear. */
const CREDENTIAL_SHAPES: RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|$)/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bA[KS]IA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g,
];

/** `sk-…`, but also how `pk_constraints_migration_v2` starts, so the rest has to look random. */
const PREFIXED_KEY = /\b(?:(?:sk|pk|rk)[-_]|github_pat_)[A-Za-z0-9_-]{16,}/g;

/** A quoted value (group "quoted"), or a bare one that ends at a quote, comma, or non-ASCII text. */
const VALUE =
  "(?:(?<quote>\\\\?[\"'`])(?<quoted>[^\\s\\u0080-\\uffff]{1,200}?)\\k<quote>|" +
  "(?:\\\\?[\"'`])?(?<bare>[^\\s\"'`,;\\u0080-\\uffff]+))";
const PASSWORD_WORDS = "password|passwd|passphrase|密码|口令";
const KEY_WORDS = "secret(?:[ _-]?key)?|token|(?:api|access|private)[ _-]?key|密钥";

const ASSIGNED_VALUE = new RegExp(
  `(?:(?<password>${PASSWORD_WORDS})|${KEY_WORDS})(?:\\\\?["'\`])?[ \\t]{0,8}` +
    `(?<operator>:=|={1,3}|[:：]|[是为][:：]?|(?<=[ \\t])is(?=[ \\t]))(?<gap>[ \\t]{0,8})${VALUE}`,
  "gi",
);
const FLAG_VALUE = new RegExp(
  `-(?:(?<password>${PASSWORD_WORDS})|${KEY_WORDS})[ \\t]{1,8}${VALUE}`,
  "gi",
);
const BEARER_VALUE = new RegExp(`\\bBearer[ \\t]{1,8}${VALUE}`, "gi");
const BASIC_AUTH_VALUE =
  /(\bAuthorization["']?[ \t]{0,8}[:=][ \t]{0,8}["']?Basic[ \t]{1,8})([A-Za-z0-9+/=]{6,})/gi;
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]{0,19}:\/\/[^\s:/@]*:)([^\s@/]+)(?=@)/gi;

/** `$NAME`, `${…}`, `<placeholder>`, `[…]`, `%NAME%` or a call: names a value without being it. */
const CODE_REFERENCE =
  /^(?:\$(?:[{(]|[A-Za-z_]+$|[A-Z][A-Z0-9_]*$)|[<>{[(]|%(?:\w+%|[a-z]$)|[A-Za-z_$][\w$.?]*\()/;
const EXAMPLE_VALUE =
  /^(?:[*x.-]+|null|nil|none|undefined|true|false|empty|missing|invalid|expired|required|optional|string|number|boolean|object|any|unknown|example|placeholder|change[-_]?me|test|todo)$/i;
const DOTTED_NAME = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/;
const ROOTED_PATH_OR_URL = /^(?:(?:~|\.{1,2})?\/|[a-z][a-z0-9+.-]{0,19}:\/\/)/i;
const TECH_TERM =
  /^(?:sha|md|hs|rs|es|ps|utf|base|oauth|http|uuid|uuidv|argon|pbkdf|aes|rsa|ed|chacha|poly|secp)\d{1,5}[a-z]{0,3}\d?$/i;
const WORD = /^(?:[a-z]*(?:v\d{1,2})?|[a-z]?\d{1,4}[a-z]?)$/i;

const isMadeOfWords = (value: string): boolean =>
  value.split(/[-_./:+]+/).every((part) => WORD.test(part) || TECH_TERM.test(part));

/** Generated keys are long unbroken runs of letters and digits; words and paths are not. */
function hasRandomRun(value: string): boolean {
  const isMixed = (run: string) => /\d/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run);
  // AWS secret keys are 40 base64 characters whose slashes can break up every run.
  if (/^[A-Za-z0-9/+]{40}$/.test(value) && isMixed(value)) return true;
  return (value.match(/[A-Za-z0-9]{16,}/g) ?? []).some(
    (run) => isMixed(run) || (run.length >= 20 && /\d/.test(run) && /[A-Za-z]/.test(run)),
  );
}

function looksLikeCredential(
  value: string,
  context: { isPassword: boolean; isAssigned: boolean },
): boolean {
  if (CODE_REFERENCE.test(value)) return false;
  if (hasRandomRun(value)) return true;
  const core = value.replace(/[)\]}>([{<.,:!?*\\]+$/, "");
  if (EXAMPLE_VALUE.test(value) || EXAMPLE_VALUE.test(core)) return false;
  if (DOTTED_NAME.test(core) || ROOTED_PATH_OR_URL.test(core) || TECH_TERM.test(core)) return false;
  if (core.includes("/") && /\.[a-z]{1,5}$/i.test(core)) return false;
  if (!context.isPassword && !/[a-z]/i.test(core)) return false;
  if (context.isAssigned && value.length >= 4) return true;
  if (value.length < 6 || isMadeOfWords(core)) return false;
  return /\d/.test(core) || (context.isPassword && /[!@#$%^&*+=~]/.test(core));
}

interface ValueGroups {
  password?: string;
  operator?: string;
  gap?: string;
  quote?: string;
  quoted?: string;
  bare?: string;
}

/** Replaces the value at the end of a match, keeping closing brackets and punctuation. */
function redactMatchedValue(match: string, ...rest: unknown[]): string {
  const groups = rest.at(-1) as ValueGroups;
  const isQuoted = groups.quoted !== undefined;
  const raw = groups.quoted ?? groups.bare ?? "";
  const value = isQuoted
    ? raw
    : raw.replace(/&[A-Za-z_][\w.-]*=.*$/, "").replace(/[)\]}>.,:?\\]+$/, "");
  const isAssigned = /^:?=$/.test(groups.operator ?? "") && (isQuoted || groups.gap === "");
  if (!looksLikeCredential(value, { isPassword: Boolean(groups.password), isAssigned })) {
    return match;
  }
  const tail = isQuoted ? raw.length + (groups.quote?.length ?? 0) : raw.length;
  const start = match.length - tail;
  return match.slice(0, start) + REDACTED + match.slice(start + value.length);
}

/**
 * Runs before anything is written, so a false hit destroys the user's words
 * for good. A keyword is therefore never enough: the value itself has to look
 * like a credential.
 */
export function redactSecrets(text: string): string {
  let out = text;
  for (const shape of CREDENTIAL_SHAPES) out = out.replace(shape, REDACTED);
  return out
    .replace(PREFIXED_KEY, (match) => (hasRandomRun(match) ? REDACTED : match))
    .replace(URL_PASSWORD, (match, head: string, password: string) =>
      CODE_REFERENCE.test(password) ? match : head + REDACTED,
    )
    .replace(BASIC_AUTH_VALUE, (match, head: string, encoded: string) =>
      /[0-9=]|[a-z][A-Z]/.test(encoded) ? head + REDACTED : match,
    )
    .replace(ASSIGNED_VALUE, redactMatchedValue)
    .replace(FLAG_VALUE, redactMatchedValue)
    .replace(BEARER_VALUE, redactMatchedValue);
}

/** Where credentials are passed on: after a word for one, in headers, URLs and `curl -u`. */
const CREDENTIAL_PLACES = [
  new RegExp(
    `(?:${PASSWORD_WORDS}|${KEY_WORDS})(?:\\\\?["'])?[\\s:=]{1,8}(?:\\\\?["'])?([^\\s"'&\\\\]*)`,
    "gi",
  ),
  /\b(?:authorization|cookie|x-[\w-]{1,60})["']?\s{0,8}[:=]\s{0,8}["']?([^"'\n]*)/gi,
  /[?&][^\s=&]{1,60}=([^\s&"'#]*)/g,
  /(?:^|\s)(?:-u|--user)[\s=]{0,8}["']?([^\s"']*)/g,
  /\b[a-z][a-z0-9+.-]{0,19}:\/\/([^\s/@"']*)@/gi,
];

/**
 * For text that is refused rather than altered, such as a command. A test password somebody made
 * up may stay, so outside the shapes above a value has to look generated.
 */
export function holdsCredential(text: string): boolean {
  const isGenerated = (value: string) => hasRandomRun(value.replace(/\$\{?\w+\}?/g, ""));
  return (
    CREDENTIAL_SHAPES.some((shape) => text.search(shape) >= 0) ||
    (text.match(PREFIXED_KEY) ?? []).some(hasRandomRun) ||
    CREDENTIAL_PLACES.some((place) =>
      Array.from(text.matchAll(place)).some(([, value = ""]) => isGenerated(value)),
    )
  );
}
