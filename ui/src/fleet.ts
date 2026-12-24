import { useCallback, useEffect, useMemo, useState } from "react";
import type { Standing } from "../../src/engine/standing.js";
import { getDemoProject, type Locale } from "./i18n";
import { oneAtATime } from "./oneAtATime";
import { ask } from "./service";
import type { FleetAttentionItem, FleetServerStatus } from "./types";

/** How often to ask, in milliseconds: while the list is on the screen, beside it, or unseen. */
const PAUSES = { shown: 5_000, beside: 15_000, unseen: 30_000 };

/** What waits in each project. One that cannot be asked keeps its number, or it would seem new later. */
export const noteWaiting = (
  before: ReadonlyMap<string, number>,
  fleet: FleetServerStatus[],
): Map<string, number> =>
  new Map(
    fleet.map(({ workspaceId: id, attentionCount, problem }) => [
      id,
      problem ? (before.get(id) ?? 0) : attentionCount,
    ]),
  );

export const nameOf = ({ blueprintTitle, name }: FleetServerStatus): string =>
  blueprintTitle || name;

/** Its folder and branch, to tell it from another project with the same title. */
export const placeOf = (project: FleetServerStatus): string =>
  [...new Set([project.name, project.branch])]
    .filter((part) => part && part !== nameOf(project))
    .join(" · ");

/** Finished work is only listed because it fails now. */
export const isBroken = ({ humanState }: FleetAttentionItem): boolean =>
  humanState === "human_accepted";

/**
 * Where a request goes that somebody is writing. It stays where it was meant to go, also while that
 * project is away for a moment: otherwise the text would end up in another one.
 */
export const keepTarget = (
  chosen: string,
  fleet: FleetServerStatus[],
  preferred: Array<string | null | undefined>,
): string =>
  chosen ||
  preferred.find((id) => fleet.some(({ workspaceId }) => workspaceId === id)) ||
  fleet[0]?.workspaceId ||
  "";

/** How many finished things fail now, counted like the sentence at the top of the home page. */
export const countBroken = ({ attentionItems }: FleetServerStatus): number =>
  attentionItems.filter(isBroken).reduce((sum, { others = 0 }) => sum + 1 + others, 0);

/** How it stands, as at the top of its home page. An older version only tells what waits there. */
export function toneOf(project: FleetServerStatus): Standing["tone"] {
  const { problem, standing, attentionCount } = project;
  if (problem) return "danger";
  if (standing) return standing.tone;
  return countBroken(project) > 0 ? "danger" : attentionCount > 0 ? "warn" : "neutral";
}

const NOTHING_YET = { fleet: [] as FleetServerStatus[], waiting: new Map<string, number>() };

/** All projects that run on this computer. */
export function useFleet({ locale, place }: { locale: Locale; place: keyof typeof PAUSES }) {
  const [{ fleet, waiting }, setKnown] = useState(NOTHING_YET);
  const setFleet = useCallback(
    (next: FleetServerStatus[]) =>
      setKnown((before) => ({ fleet: next, waiting: noteWaiting(before.waiting, next) })),
    [],
  );
  const refresh = useMemo(
    () =>
      oneAtATime(async () => {
        try {
          const answer = await ask<{ fleet: FleetServerStatus[] }>({ locale }, "/api/fleet");
          setFleet(answer.fleet.map((project) => getDemoProject(project, locale)));
        } catch {
          // The page says at the top that nobody answers. The list stays as it was.
        }
      }),
    [locale, setFleet],
  );
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, PAUSES[place]);
    return () => clearInterval(timer);
  }, [refresh, place]);
  return {
    ...{ fleet, setFleet, refresh },
    waiting: [...waiting.values()].reduce((sum, count) => sum + count, 0),
  };
}
