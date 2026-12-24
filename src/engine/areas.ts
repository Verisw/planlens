import { createHash } from "node:crypto";
import path from "node:path";
import { matcherOf } from "./glob.js";
import type { AreaEvent, JournalEvent } from "./journal.js";

export interface Attachment {
  kind: "rule" | "deadEnd" | "example";
  id: string;
  paths: string[];
  /** The milestone it was made for. */
  nodeId?: string;
  /** When it was first written down, as far as anybody knows. */
  at?: string;
}

export interface Attached {
  rules: string[];
  deadEnds: string[];
  examples: string[];
}

export interface Area {
  id: string;
  name: string;
  paths: string[];
  /** The owner named it or put it together. */
  isNamed: boolean;
  /** What a change has to name. */
  base: string;
  attached: Attached;
}

export interface CardLayout {
  milestones: Map<string, Attached>;
  /** For the whole project. */
  project: Attached;
  areas: Area[];
}

const LISTS = { rule: "rules", deadEnd: "deadEnds", example: "examples" } as const;

const noneAttached = (): Attached => ({ rules: [], deadEnds: [], examples: [] });
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const hashOf = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 12);

const tidy = (file: string): string =>
  file
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");

export const areaBase = (name: string, paths: string[]): string => hashOf([name, paths]);

/** The record in force for every area the owner named. */
export function namedAreas(events: JournalEvent[]): Map<string, AreaEvent> {
  const named = new Map<string, AreaEvent>();
  for (const event of events) {
    if (event.kind !== "area") continue;
    if (event.status === "removed") named.delete(event.areaId);
    else named.set(event.areaId, event);
  }
  return named;
}

/** Since when each folder has belonged to an area the owner named, under whatever name. */
function heldSince(events: AreaEvent[]): Map<string, number> {
  let since = new Map<string, number>();
  for (const [i, { at }] of events.entries()) {
    const named = Array.from(namedAreas(events.slice(0, i + 1)).values());
    const folders = named.flatMap(({ paths }) => paths);
    since = new Map(folders.map((folder) => [folder, since.get(folder) ?? Date.parse(at)]));
  }
  return since;
}

/**
 * The files each pattern stands for. It is run over them once, however many things name it. Where
 * it is the name of a file, not even that: a long plan holds a thousand of those.
 */
function coveredAmong(files: string[]): (pattern: string) => string[] {
  const known = new Map(files.map((file) => [file, [file]]));
  return (pattern) => {
    let found = known.get(pattern);
    if (!found) {
      found = files.filter(matcherOf([pattern]));
      known.set(pattern, found);
    }
    return found;
  };
}

/**
 * Whether the patterns hold all that a path stands for. Its wildcards are filled with a name that
 * no file has, so only patterns that are as wide match it.
 */
function holderOf(patterns: string[]): (file: string) => boolean {
  const matches = matcherOf(patterns.map(tidy));
  return (raw) => {
    const file = tidy(raw);
    const filled = file.replace(/\*\*\/?/g, "~/~/").replace(/[*?]/g, "~");
    // Without wildcards it may be a file, or a folder with all that is in it.
    return matches(filled) || (filled === file && matches(`${file}/~/~`));
  };
}

const isWithin = ({ paths }: Attachment, holds: (file: string) => boolean): boolean =>
  paths.length > 0 && paths.every(holds);

/** The folder or top-level file a path stands for; a pattern without a fixed folder stays itself. */
function anchorOf(raw: string, isFolder: (file: string) => boolean): string {
  const file = tidy(raw);
  const wildcard = file.search(/[*?]/);
  if (wildcard < 0 && (/[\\/]$/.test(raw) || isFolder(file))) return `${file}/**`;
  const fixed = wildcard < 0 ? file : file.slice(0, wildcard);
  const slash = fixed.lastIndexOf("/");
  return slash < 0 ? file : `${fixed.slice(0, slash)}/**`;
}

function nameOf(paths: string[]): string {
  const bare = paths.map((item) => item.replace(/\/\*\*$/, ""));
  return `${bare.slice(0, 2).join(" + ")}${bare.length > 2 ? "…" : ""}`;
}

const toArea = (id: string, name: string, paths: string[], isNamed: boolean): Area => ({
  id,
  name,
  paths,
  isNamed,
  base: areaBase(name, paths),
  attached: noneAttached(),
});

/**
 * Says which cards everything hangs on: those that hold all it is about. What reaches further has a
 * card of its own, which grows from the folders it names; joining one never changes its paths. An
 * area the owner named is such a card as well. It also takes in what is written down later about a
 * folder inside of it, but nothing older, so that a name never takes another card away.
 */
export function layOutCards(input: {
  attachments: Attachment[];
  milestones: Array<{ id: string; expectedFiles: string[] }>;
  areaEvents: AreaEvent[];
  files: string[];
}): CardLayout {
  const { areaEvents, files } = input;
  const covered = coveredAmong(files);
  const isFolder = (file: string) =>
    files.length > 0
      ? covered(file).some((found) => found !== file)
      : // Nobody can look it up without git. A name without an ending is most likely one.
        !path.posix.basename(file).includes(".");
  const plan = input.milestones.map(({ id, expectedFiles }) => ({
    id,
    holds: holderOf(expectedFiles),
    attached: noneAttached(),
  }));
  const since = heldSince(areaEvents);
  const named = Array.from(namedAreas(areaEvents).values(), ({ areaId, name, paths }) => ({
    area: toArea(areaId, name, paths, true),
    folders: paths.map((folder) => ({ since: since.get(folder)!, holds: holderOf([folder]) })),
  }));
  const areas = named.map(({ area }) => area);
  const project = { attached: noneAttached() };
  const hang = ({ kind, id }: Attachment, on: Array<{ attached: Attached }>) => {
    for (const { attached } of on) attached[LISTS[kind]].push(id);
  };
  const sharing = (anchors: string[]) =>
    areas.filter(({ paths }) => anchors.some((anchor) => paths.includes(anchor)));

  const loose: Array<{ thing: Attachment; anchors: string[]; around: Area[] }> = [];
  for (const thing of input.attachments) {
    const on = plan.filter(({ id, holds }) => id === thing.nodeId || isWithin(thing, holds));
    if (on.length > 0) {
      hang(thing, on);
      continue;
    }
    const at = Date.parse(thing.at ?? "");
    const around = named
      .filter(({ folders }) => {
        const taking = folders.filter((folder) => folder.since <= at);
        return isWithin(thing, (file) => taking.some(({ holds }) => holds(file)));
      })
      .map(({ area }) => area);
    const anchors = Array.from(new Set(thing.paths.map((file) => anchorOf(file, isFolder)))).sort();
    const isProjectWide =
      anchors.length === 0 ||
      thing.paths.some((file) => /^[*?]/.test(tidy(file))) ||
      anchors.some((anchor) => covered(anchor).length * 2 > files.length);
    const isOnNamed = around.length + sharing(anchors).length > 0;
    if (isProjectWide && !isOnNamed) hang(thing, [project]);
    else loose.push({ thing, anchors, around });
  }

  // In an order of their own, so that the cards do not depend on the order of the input. What a
  // named area takes in comes last: by then every folder that has a card of its own has it.
  loose.sort(
    (a, b) =>
      a.around.length - b.around.length ||
      Number(a.anchors.length > 1) - Number(b.anchors.length > 1) ||
      compare(a.anchors.join("\n"), b.anchors.join("\n")),
  );
  for (const { thing, anchors, around } of loose) {
    let on = sharing(anchors);
    if (on.length === 0) on = around;
    if (on.length === 0) {
      on = [toArea(`auto:${hashOf(anchors)}`, nameOf(anchors), anchors, false)];
      areas.push(...on);
    }
    hang(thing, on);
  }

  for (const { attached } of [project, ...plan, ...areas]) {
    for (const list of Object.values(attached)) list.sort(compare);
  }
  return {
    milestones: new Map(plan.map(({ id, attached }) => [id, attached])),
    project: project.attached,
    areas: areas.sort((a, b) => compare(a.name, b.name) || compare(a.id, b.id)),
  };
}
