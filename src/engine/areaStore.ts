import { randomBytes } from "node:crypto";
import { areaBase, type CardLayout, namedAreas } from "./areas.js";
import { LockBusyError } from "./fileStore.js";
import {
  type AreaEvent,
  appendJournalEvents,
  type JournalEventInput,
  MAX_FILES,
  readJournal,
  withJournalLock,
} from "./journal.js";

const MAX_NAME_CHARS = 60;

export type AreaProblemCode =
  | "unknown"
  | "stale-base"
  | "empty"
  | "too-long"
  | "busy"
  | "unreadable";

/** A change that was refused. Nothing was written. */
export class AreaProblem extends Error {
  constructor(
    readonly code: AreaProblemCode,
    readonly detail = "",
  ) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "AreaProblem";
  }
}

export interface AreaTarget {
  id: string;
  /** `Area.base` of the card the owner was looking at. */
  base: string;
}

/** The cards as the owner may have seen them, for those nobody has named yet. */
type Layout = Pick<CardLayout, "areas">;
type Records = Map<string, AreaEvent>;
type NewRecord = Extract<JournalEventInput, { kind: "area" }>;

/** `plan` says what to write, knowing what is there. When it throws, nothing is written. */
function change(cwd: string, plan: (named: Records) => NewRecord[]): AreaEvent[] {
  try {
    return withJournalLock(cwd, () => {
      const { events, readError } = readJournal(cwd);
      if (readError) throw new AreaProblem("unreadable", readError);
      return appendJournalEvents(cwd, plan(namedAreas(events))) as AreaEvent[];
    });
  } catch (error) {
    throw error instanceof LockBusyError ? new AreaProblem("busy") : error;
  }
}

/** The card to change, once it is certain that the owner has seen it as it is now. */
function requireRead(named: Records, layout: Layout, { id, base }: AreaTarget) {
  const record = named.get(id);
  const card = record ?? layout.areas.find((area) => area.id === id && !area.isNamed);
  if (!card) throw new AreaProblem("unknown", id);
  const { name, paths } = card;
  // A grown card that somebody has meanwhile written down is not the one the owner saw.
  const isTaken =
    !record &&
    Array.from(named.values()).some((other) => paths.every((item) => other.paths.includes(item)));
  if (isTaken || base !== areaBase(name, paths)) throw new AreaProblem("stale-base", name);
  return { name, paths, record };
}

function cleanName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new AreaProblem("empty");
  const length = Array.from(name).length;
  if (length > MAX_NAME_CHARS) throw new AreaProblem("too-long", `${length} > ${MAX_NAME_CHARS}`);
  return name;
}

const newId = (): string => `area:${randomBytes(6).toString("hex")}`;

const recordOf = (
  areaId: string,
  name: string,
  paths: string[],
  status: AreaEvent["status"] = "active",
): NewRecord => ({ kind: "area", source: "human", areaId, name, paths, status });

export function renameArea(
  cwd: string,
  layout: Layout,
  target: AreaTarget & { name: string },
): AreaEvent {
  const name = cleanName(target.name);
  return change(cwd, (named) => {
    const { paths, record } = requireRead(named, layout, target);
    return [recordOf(record?.areaId ?? newId(), name, paths)];
  })[0]!;
}

/** Two or more cards become one named area that has the paths of all. */
export function mergeAreas(
  cwd: string,
  layout: Layout,
  { items, name }: { items: AreaTarget[]; name?: string | undefined },
): AreaEvent {
  const given = name === undefined ? undefined : cleanName(name);
  return change(cwd, (named) => {
    const unique = Array.from(new Map(items.map((item) => [item.id, item])).values());
    if (unique.length < 2) throw new AreaProblem("empty");
    const cards = unique.map((item) => requireRead(named, layout, item));
    const paths = Array.from(new Set(cards.flatMap((card) => card.paths))).sort();
    // The journal would drop the rest without telling anyone.
    if (paths.length > MAX_FILES) {
      throw new AreaProblem("too-long", `${paths.length} > ${MAX_FILES}`);
    }
    const old = cards.flatMap((card) => card.record ?? []);
    const areaId = old[0]?.areaId ?? newId();
    return [
      recordOf(areaId, given ?? cards[0]!.name, paths),
      ...old
        .filter((record) => record.areaId !== areaId)
        .map((record) => recordOf(record.areaId, record.name, record.paths, "removed")),
    ];
  })[0]!;
}

/** Forgets what the owner called it, so that the card grows by itself again. */
export function removeArea(cwd: string, layout: Layout, target: AreaTarget): void {
  change(cwd, (named) => {
    const { name, paths, record } = requireRead(named, layout, target);
    // A card that grew by itself has no record to forget.
    if (!record) throw new AreaProblem("unknown", target.id);
    return [recordOf(record.areaId, name, paths, "removed")];
  });
}
