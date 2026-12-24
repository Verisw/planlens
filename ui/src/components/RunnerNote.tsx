import type { Messages } from "../i18n";
import type { RunnerInfo } from "../types";

export const nameRunner = (t: Messages, { label, repoCommand }: RunnerInfo): string =>
  repoCommand ? `${label} · ${t.runnerFromRepo}` : label;

/**
 * Below a choice of AIs: a command that came with the repository could be anything, so it is shown,
 * with the chosen model in its place, which could be anything as well.
 */
export function RunnerNote({
  runner,
  model,
  leftOut,
  t,
}: {
  runner?: RunnerInfo;
  model: string;
  leftOut: string[];
  t: Messages;
}) {
  return (
    <>
      {runner?.repoCommand && (
        <p className="caption-5 max-h-24 overflow-y-auto text-[var(--pl-badge-warn-text)]">
          {t.runnerFromRepo} · {t.runnerRuns}{" "}
          <code className="font-mono break-all whitespace-pre-wrap">
            {runner.repoCommand.split("{{model}}").join(model.trim() || "{{model}}")}
          </code>
        </p>
      )}
      {leftOut.length > 0 && (
        <p className="caption-5 break-words text-[var(--pl-text-muted)]">
          {t.runnerLeftOut.replace("{names}", () => leftOut.join(", "))}
        </p>
      )}
    </>
  );
}
