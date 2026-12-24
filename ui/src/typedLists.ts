/** Lists as people type them into a text box. */

const nonEmpty = (items: string[]): string[] => items.map((item) => item.trim()).filter(Boolean);

export const splitPaths = (value: string): string[] => nonEmpty(value.split(/[,，\n]/));
export const splitLines = (value: string): string[] => nonEmpty(value.split("\n"));
