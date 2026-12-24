/**
 * How long a text for an agent is without the line that says how to run its commands. That line
 * holds the folders of PlanLens and of the project, so it comes on top of every limit.
 */
export const sizeOf = (text: string): number =>
  text
    .split("\n")
    .filter((line) => !/<(?:命令|command)>/.test(line))
    .join("\n").length;
