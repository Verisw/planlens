import { useCallback, useRef, useState } from "react";
import { isPartOfFullRun } from "../../src/engine/standing";
import { changeExamples } from "./exampleChanges";
import { fill, listRerun } from "./home";
import { type Locale, MESSAGES } from "./i18n";
import { ask, reasonOf } from "./service";
import type { ActivityEvent, ExampleView, ReconciledNode } from "./types";

/** How far a run of all checks is. */
export interface RerunProgress {
  total: number;
  done: number;
  /** What runs now: a milestone, or else what the server calls it. */
  nodeId?: string;
  message?: string;
}

function step(run: RerunProgress, { kind, nodeId, message }: ActivityEvent): RerunProgress {
  if (kind === "verify_start") return { ...run, nodeId, message };
  if (kind === "verify_done") return { ...run, done: Math.min(run.done + 1, run.total) };
  return run;
}

/** What a run of everything would run, and how many examples it leaves out. */
export function planRerun(nodes: ReconciledNode[], examples: ExampleView[]) {
  const { ids, leftOut } = listRerun(examples);
  // Milestones that share a command are checked by one run of it.
  const checks = new Set(nodes.filter(isPartOfFullRun).map(({ verifyCmd }) => verifyCmd?.trim()))
    .size;
  // A new wording that waits is run next to the present one.
  const wordings = examples.filter(
    ({ exampleId, proposal }) => proposal && ids.includes(exampleId),
  );
  return { ids, checks, total: checks + ids.length + wordings.length, leftOut };
}

/** Runs all checks of a project one after the other. `note` counts what the server reports. */
export function useRerun(options: {
  apiBase: string;
  locale: Locale;
  onToast: (kind: "success" | "error", text: string) => void;
  onChanged: () => void;
}) {
  const { apiBase, locale, onToast, onChanged } = options;
  const t = MESSAGES[locale];
  const [runs, setRuns] = useState<{ apiBase: string; progress: RerunProgress } | null>(null);
  const shownBase = useRef(apiBase);
  shownBase.current = apiBase;

  const note = useCallback(
    (event: ActivityEvent) =>
      setRuns((run) => run && { ...run, progress: step(run.progress, event) }),
    [],
  );

  const start = async (nodes: ReconciledNode[], examples: ExampleView[]) => {
    const { ids, checks, total } = planRerun(nodes, examples);
    setRuns({ apiBase, progress: { total, done: 0 } });
    let failed = 0;
    let problem: string | undefined;
    try {
      if (checks > 0) {
        const { failedCount } = await ask<{ failedCount: number }>(
          { apiBase, locale },
          "/api/verify/all",
          {},
        );
        failed += failedCount;
      }
      if (ids.length > 0) {
        const { refusal, examples: after = [] } = await changeExamples(
          { apiBase, locale },
          { action: "run", ids },
        );
        problem = refusal?.text;
        failed += after.filter(
          ({ exampleId, state }) => ids.includes(exampleId) && state !== "passed",
        ).length;
      }
    } catch (err: unknown) {
      problem = `${t.checkNotRun}${reasonOf(err)}`;
    }
    setRuns(null);
    // The owner looks at another project by now.
    if (shownBase.current !== apiBase) return;
    if (problem) onToast("error", problem);
    else if (failed > 0) onToast("error", fill(t.rerunFailed, { n: failed, all: total }));
    else onToast("success", fill(t.rerunPassed, { all: total }));
    onChanged();
  };

  return { progress: runs?.apiBase === apiBase ? runs.progress : null, start, note };
}
