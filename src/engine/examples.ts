import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { contentIdOf, showsResult } from "./exampleCheck.js";
import { type ExampleEvent, findRetractions, type JournalEvent } from "./journal.js";
import { REDACTED } from "./secretPatterns.js";

/**
 * Examples as they stand, worked out from the journal on every read. Agents propose them; what
 * the owner confirmed stays in force until the owner decides otherwise.
 */
export interface Example {
  exampleId: string;
  label: string;
  /** Confirmed by the owner; without that, the latest proposal. */
  current: ExampleEvent;
  isConfirmed: boolean;
  /** A later wording of a confirmed example that waits for the owner. */
  proposal?: ExampleEvent;
  isRetired: boolean;
  /** Changes with `current` and `proposal`; every change names it. */
  base: string;
}

interface Draft {
  confirmed?: ExampleEvent;
  retired?: ExampleEvent;
  /** What the owner has not decided about, oldest first. */
  proposals: ExampleEvent[];
}

type Wording = Pick<ExampleEvent, "check" | "contentId">;

const isAltered = ({ check, contentId }: Wording): boolean => contentIdOf(check) !== contentId;

/**
 * A value in it became a known secret after it was written, so nobody can read what it says. The
 * example is still there: it only cannot run, or be written again, before that value is replaced.
 */
export const isHidden = (version: Wording): boolean =>
  isAltered(version) && JSON.stringify(version.check).includes(REDACTED);

/** A value in it was erased for good: it must not run. */
const isVoid = (version: Wording): boolean => isAltered(version) && !isHidden(version);

function applyRecord(draft: Draft, event: ExampleEvent): Draft {
  if (event.source !== "human" || event.status === "proposed") {
    const isProposal = event.status !== "retired" && !isVoid(event);
    return isProposal ? { ...draft, proposals: [...draft.proposals, event] } : draft;
  }
  // The wording before an erased one had been replaced, so it does not come back either.
  if (isVoid(event)) return { proposals: [] };
  if (event.status === "retired") return { retired: event, proposals: [] };
  // With the same content only a setting changed, so what waits for an answer still does.
  const isSameContent = draft.confirmed?.contentId === event.contentId;
  return { confirmed: event, proposals: isSameContent ? draft.proposals : [] };
}

function collectDrafts(events: JournalEvent[]): Map<string, Draft> {
  const withdrawn = findRetractions(events);
  const drafts = new Map<string, Draft>();
  for (const event of events) {
    if (event.kind !== "example" || withdrawn.has(event.id)) continue;
    const draft = drafts.get(event.exampleId) ?? { proposals: [] };
    drafts.set(event.exampleId, applyRecord(draft, event));
  }
  return drafts;
}

/** A status that is spelled out runs the same, but only then does the example show a result. */
const isSameWording = (a: ExampleEvent, b: ExampleEvent): boolean =>
  a.contentId === b.contentId &&
  a.title === b.title &&
  isDeepStrictEqual(a.paths, b.paths) &&
  showsResult(a.check) === showsResult(b.check);

/** `events` as `readJournal` returns them, in the order they were written. */
export function deriveExamples(events: JournalEvent[]): Example[] {
  const taken = new Set<string>();
  // Worktrees that cannot see each other's records may both have given out a number.
  const uniqueLabel = (label: string): string => {
    let free = label;
    for (let n = 2; taken.has(free.toLowerCase()); n += 1) free = `${label}-${n}`;
    taken.add(free.toLowerCase());
    return free;
  };
  return Array.from(collectDrafts(events).values()).flatMap((draft): Example[] => {
    const { confirmed, retired, proposals } = draft;
    const latest = proposals.at(-1);
    const current = confirmed ?? latest ?? retired;
    if (!current) return [];
    const proposal = confirmed && latest && !isSameWording(latest, confirmed) ? latest : undefined;
    const ids = JSON.stringify([current.id, proposal?.id]);
    return [
      {
        exampleId: current.exampleId,
        label: uniqueLabel(current.label),
        current,
        isConfirmed: current === confirmed,
        ...(proposal ? { proposal } : {}),
        isRetired: current === retired,
        base: createHash("sha256").update(ids).digest("hex").slice(0, 8),
      },
    ];
  });
}

/** Every wording the owner has not decided about, also those a later one replaced. */
export const listProposals = (events: JournalEvent[], exampleId: string): ExampleEvent[] =>
  collectDrafts(events).get(exampleId)?.proposals ?? [];

/** Labels are typed by hand, so case does not matter; full ids work too. */
export function findExample(examples: Example[], name: string): Example | undefined {
  const wanted = name.trim().toLowerCase();
  return examples.find(({ label, exampleId }) =>
    [label, exampleId].some((known) => known.toLowerCase() === wanted),
  );
}
