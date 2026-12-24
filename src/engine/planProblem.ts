import { readFileSync } from "node:fs";
import path from "node:path";
import { loadBlueprintFromDisk, WorkspaceFileError } from "./workspace.js";

/** Why a file of the project cannot be read, for whoever has to put it right. */
export interface FileProblem {
  file: string;
  /** Where it stops being JSON, counted from 1. */
  line?: number;
  /** When it is JSON that says something wrong: what, in the words of the check. */
  detail?: string;
}

/** Whether a text is fine as far as it goes: JSON.parse only complains about its end. */
function isGoodStart(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch (error) {
    const message = (error as Error).message;
    const at = /at position (\d+)/.exec(message)?.[1];
    return at === undefined
      ? /end of JSON input/.test(message)
      : Number(at) >= text.trimEnd().length;
  }
}

/** The line at which a text stops being JSON. Not every version of Node tells where that is. */
function findBrokenLine(text: string): number | undefined {
  try {
    JSON.parse(text);
    return undefined;
  } catch {
    const lines = text.trimEnd().split("\n");
    let good = 0;
    let bad = lines.length;
    while (bad - good > 1) {
      // Cut between lines, where no word is cut in two.
      const middle = Math.floor((good + bad) / 2);
      if (isGoodStart(lines.slice(0, middle).join("\n"))) good = middle;
      else bad = middle;
    }
    return bad;
  }
}

/** Undefined for an error that is about something else. */
export function explainFileError(cwd: string, error: unknown): FileProblem | undefined {
  if (!(error instanceof WorkspaceFileError) || error.code !== "INVALID") return undefined;
  const { filePath: file, message } = error;
  let line: number | undefined;
  try {
    line = findBrokenLine(readFileSync(path.resolve(cwd, file), "utf8"));
  } catch {
    // Gone since then, or no longer allowed to be read.
  }
  return { file, ...(line ? { line } : { detail: message.replace(`Invalid ${file}: `, "") }) };
}

export function findPlanProblem(cwd: string, planPath?: string): FileProblem | undefined {
  try {
    loadBlueprintFromDisk(cwd, planPath);
    return undefined;
  } catch (error) {
    return explainFileError(cwd, error);
  }
}

/** For the agent that has just written it. */
export function describePlanProblem(
  { file, line, detail }: FileProblem,
  locale: "zh" | "en",
): string {
  if (locale === "zh") {
    return [
      "# 计划文件现在读不出来",
      line
        ? `\`${file}\` 第 ${line} 行附近不是合法的 JSON，多半是多了或少了逗号、引号或括号。`
        : `\`${file}\` 里有一处写法不对：${detail}`,
      "先把它改好，再接着做别的：改好之前，负责人的网页停在旧的样子，检查和下一个会话也读不到计划。",
    ].join("\n");
  }
  return [
    "# The Plan File Cannot Be Read Now",
    line
      ? `\`${file}\` is no valid JSON near line ${line}. Most often a comma, a quote or a bracket is missing or one too many.`
      : `Something in \`${file}\` is written the wrong way: ${detail}`,
    "Repair it before you go on: until then the owner's page shows how things were before, and neither the checks nor the next session can read the plan.",
  ].join("\n");
}
