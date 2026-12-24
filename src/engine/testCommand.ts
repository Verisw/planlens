/** Recognises commands that run a project's checks, however they are wrapped or chained. */

// Each flag list can be read in only one way, so long input cannot make matching slow.
const FLAGS = String.raw`(?:\s+-[\w-]*(?:=\S+)?)*`;
const FLAGS_WITH_VALUES = String.raw`(?:\s+-[\w-]*(?:=\S+|\s+[^\s-]\S*)??)*`;
const SCRIPT_FLAGS = String.raw`(?:\s+(?:--(?:prefix|workspace|filter|cwd|dir)|-[wCF])(?:=|\s+)\S+|\s+-[\w-]*(?:=\S+)?)*`;
/** Folder in front of an executable, as in `node_modules/.bin/vitest`. */
const FOLDER = String.raw`(?:[^\s"'=]*\/)?`;

const anyOf = (...patterns: string[]) => `(?:${patterns.join("|")})`;

/** Prefixes that run the rest of the line as it is. */
const TRANSPARENT = `${anyOf(
  String.raw`[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*`,
  String.raw`${FOLDER}(?:env|time|command|exec|nohup|sudo|nice(?:\s+-n\s*\d+)?|g?timeout\s+\d\S*)${FLAGS}`,
  // RTK shortens output for AI agents; its hook turns `npx vitest run` into `rtk vitest`.
  String.raw`${FOLDER}rtk(?:\s+(?:proxy|test|err|summary)(?=\s))?${FLAGS}`,
)}\\s+`;

/** Prefixes that find a tool and run it. */
const LAUNCHER = `${anyOf(
  `${FOLDER}(?:npx|bunx|pnpx)`,
  String.raw`npm\s+(?:exec|x)`,
  String.raw`(?:pnpm|yarn|bun)(?:\s+(?:exec|dlx|x|run))?`,
  String.raw`(?:uv|poetry|pipenv|pdm|rye|hatch)\s+run`,
  String.raw`bundle\s+exec`,
  String.raw`${FOLDER}(?:python|py)[\d.]*\s+-m`,
  String.raw`coverage\s+run\s+-m`,
)}${FLAGS_WITH_VALUES}\\s+`;

const SHELL = String.raw`${FOLDER}(?:ba|z|da)?sh\s+-\w*c\s+["']?\s*`;
const PREFIX = String.raw`[({\s]*${anyOf(TRANSPARENT, LAUNCHER, SHELL)}*`;

const RUNNER = anyOf(
  String.raw`(?:npm|pnpm|yarn|bun)${SCRIPT_FLAGS}\s+(?:workspace\s+\S+\s+)?(?:run(?:-script)?${SCRIPT_FLAGS}\s+)?(?:tests?|t|build|smoke|lint|type-?check|check|verify|e2e)(?![a-z])`,
  String.raw`(?:make|just|task)(?:\s+-\S*(?:\s+[^\s-]\S*)??)*\s+(?:[\w.]+[:_-])?(?:tests?|check|lint|verify)(?![a-z])`,
  String.raw`["']?${FOLDER}(?:vitest(?!\s+(?:list|init)\b)|jest|mocha|ava|pytest|py\.test|unittest|rspec|phpunit|pest|ctest|tox|nox|tsc|vue-tsc|eslint|playwright\s+test|cypress\s+run)(?=[\s"')]|$)`,
  String.raw`(?:go|deno|dart|flutter|swift|dotnet|mix|rails|rake)\s+test\b`,
  String.raw`cargo(?:\s+\+\S+)?\s+(?:test|nextest)\b`,
  String.raw`${FOLDER}(?:mvnw?|gradlew?)\s.*\b(?:test|check|verify|build)\b`,
  String.raw`${FOLDER}(?:node|tsx)(?:\s+-[\w-]*(?:=\S+|\s+[^\s-]\S*)?)*\s+--test(?=[\s"')]|$)`,
  String.raw`${FOLDER}python[\d.]*\s+(?:\S*manage\.py\s+test\b|(?:\S*\/)?test_\w+\.py)`,
  String.raw`(?:(?:ba|z)?sh\s+(?:-\w+\s+)*)?(?:\S*[/_-])?(?:run)?tests?\.sh\b`,
);

const RUN_RE = new RegExp(`^${PREFIX}${RUNNER}`);
const ONLY_PREFIX_RE = new RegExp(`^${PREFIX}$`);
const TRANSPARENT_RE = new RegExp(`^\\s*(?:${TRANSPARENT})+`);
/** These print something about the tool and check nothing. */
const INFO_RE =
  /\s--(?:version|help|init|showConfig|listTests|collect-only|no-run|clearCache)(?=[\s"')]|$)/;

const SHELL_LITERAL_RE =
  /\\[\s\S]|(?<!<)<<-?\s*(["']?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[\s\S]*?\n)??\s*\2(?=\n|$)|"(?:\\[\s\S]|[^"\\])*"|'[^']*'/g;

/** `cmd` without heredoc bodies, and with separators inside quotes blanked: those are just text. */
function shellSyntaxOnly(cmd: string): string {
  return cmd.replace(SHELL_LITERAL_RE, (literal, _quote, delimiter, restOfLine, offset) => {
    if (typeof delimiter === "string") return shellSyntaxOnly(restOfLine);
    if (literal === "\\\n") return " ";
    const before = cmd.slice(Math.max(0, offset - 40), offset);
    if (/\b(?:ba|z|da)?sh\s+-\w*c\s*$/.test(before)) return literal;
    return literal.replace(/[;&|\n]/g, " ");
  });
}

/** Whether `cmd` runs `known`, rather than only mentioning it. */
function runsCommand(cmd: string, known: string): boolean {
  if (known.length === 0) return false;
  for (let at = cmd.indexOf(known); at >= 0; at = cmd.indexOf(known, at + 1)) {
    const lastPart =
      cmd
        .slice(0, at)
        .split(/[;&|\n]/)
        .at(-1) ?? "";
    const isWhole = /^(?:[\s;&|)"']|$)/.test(cmd.slice(at + known.length));
    if (isWhole && ONLY_PREFIX_RE.test(lastPart)) return true;
  }
  return false;
}

const ONLY_TRANSPARENT_RE = new RegExp(`^\\s*(?:${TRANSPARENT})*$`);
/** Commands and words after which the next line may be skipped, or run in another folder. */
const DIVERTING_RE =
  /\|\||\b(?:cd|pushd|popd|exit|return|exec|eval|source|if|then|else|elif|for|while|until|case|select|do|function)\b/;

/**
 * Whether `cmd` ran exactly `known` in the folder it started in, for example in front of a pipe.
 * Strict on purpose, since what passes may run unattended: a command that only mentions `known`,
 * in a quote, a comment or a heredoc, must not count.
 */
export function ranExactly(cmd: string, known: string): boolean {
  const wanted = known.trim();
  if (wanted.length === 0) return false;
  for (let at = cmd.indexOf(wanted); at >= 0; at = cmd.indexOf(wanted, at + 1)) {
    if (!/^\s*(?:$|[;&|\n]|\d?>)/.test(cmd.slice(at + wanted.length))) continue;
    const [, earlier = "", start = ""] = /^([\s\S]*(?:&&|[;\n]))?([\s\S]*)$/.exec(
      cmd.slice(0, at),
    )!;
    if (
      ONLY_TRANSPARENT_RE.test(start) &&
      /^[\w\s./:=@,+%~*>|;&-]*$/.test(earlier) &&
      !DIVERTING_RE.test(earlier)
    ) {
      return true;
    }
  }
  return false;
}

/** @param projectCommands commands the project itself declared as its checks */
export function isVerificationCommand(
  cmd: string,
  projectCommands: () => string[] = () => [],
): boolean {
  const bare = shellSyntaxOnly(cmd);
  return (
    bare.split(/[;&|\n]/).some((part) => RUN_RE.test(part) && !INFO_RE.test(part)) ||
    projectCommands().some((known) => runsCommand(bare, shellSyntaxOnly(known).trim()))
  );
}

/** With a pipe, `;` or background `&`, the reported exit code may belong to another command. */
export function hidesExitCode(cmd: string): boolean {
  const bare = shellSyntaxOnly(cmd)
    .trim()
    .replace(/\d?>&\d|&>/g, "");
  return /[|;\n]|(?:^|[^&])&(?:[^&]|$)/.test(bare);
}

/** Without variables, wrappers and a trailing `2>&1`, to compare two spellings of one command. */
export function bareCommand(cmd: string): string {
  return cmd
    .replace(TRANSPARENT_RE, "")
    .replace(/\s+2>&1\s*$/, "")
    .trim();
}
