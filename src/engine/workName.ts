import type { Crew, CrewTask } from "./crews.js";
import type { OtherWork } from "./otherWork.js";

/** Shared with the page, so nothing here may need Node. */

type Named = Pick<OtherWork, "task" | "title" | "asked" | "openFiles">;

export const countOpenFiles = ({ openFiles = 0 }: Named, locale: "zh" | "en"): string => {
  if (openFiles === 0) return "";
  return locale === "zh"
    ? `${openFiles} 个文件还没提交`
    : `${openFiles} ${openFiles === 1 ? "file" : "files"} not committed yet`;
};

/** What something in work is called: by whoever does it, by its last commit, by who asked for it. */
export function nameWork(item: Named, locale: "zh" | "en"): string {
  const { task, title, asked } = item;
  if (task || title) return task || title || "";
  if (!asked) return countOpenFiles(item, locale);
  return locale === "zh" ? `你说的：${asked}` : `You asked: ${asked}`;
}

const STATES: Record<"zh" | "en", Array<[CrewTask["state"], string]>> = {
  zh: [
    ["running", "件在做"],
    ["waiting", "件还没派出去"],
    ["stopped", "件中途停了"],
    ["failed", "件没做成"],
    ["done", "件做完"],
  ],
  en: [
    ["running", "in work"],
    ["waiting", "not sent out yet"],
    ["stopped", "stopped halfway"],
    ["failed", "failed"],
    ["done", "done"],
  ],
};

export const nameCrew = ({ name }: Pick<Crew, "name">, locale: "zh" | "en"): string => {
  if (locale === "zh") return `${name || "总指挥"} 派的活`;
  return name ? `Sent out by ${name}` : "Sent out by an agent that leads others";
};

/** How far an agent is that leads others, in one line. */
export const countCrew = ({ tasks }: Pick<Crew, "tasks">, locale: "zh" | "en"): string =>
  STATES[locale]
    .map(([state, text]) => [tasks.filter((task) => task.state === state).length, text] as const)
    .filter(([count]) => count > 0)
    .map(([count, text]) => `${count} ${text}`)
    .join(locale === "zh" ? "，" : ", ");
