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
