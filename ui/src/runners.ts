import { loadPreferredRunnerId, type RunnerInfo, savePreferredRunnerId } from "./types";

/** For one from a repository the choice is for its command: another one can use the same id. */
const keyOf = ({ id, repoCommand }: RunnerInfo): string =>
  repoCommand ? `${id}: ${repoCommand}` : id;

export const rememberRunner = (runner: RunnerInfo): void => savePreferredRunnerId(keyOf(runner));

/** What is chosen before the owner chooses: the last choice, but nothing a repository brought. */
export function presetRunner(runners: RunnerInfo[]): RunnerInfo | undefined {
  const usable = runners.filter(({ available }) => available);
  const last = loadPreferredRunnerId();
  return (
    usable.find((runner) => keyOf(runner) === last) ??
    usable.find(({ repoCommand }) => !repoCommand)
  );
}
