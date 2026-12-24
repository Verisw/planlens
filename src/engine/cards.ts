import {
  type Area,
  type Attached,
  type Attachment,
  type CardLayout,
  layOutCards,
} from "./areas.js";
import type { ExampleView } from "./exampleViews.js";
import { matcherOf } from "./glob.js";
import type { AttemptEvent, JournalEvent } from "./journal.js";
import { type CheckLine, checkLineOfExamples, isMadeFor } from "./milestoneChecks.js";
import type { WorkbenchSnapshot } from "./reconciler.js";
import { isInForce, type Rule } from "./rules.js";

/** What hangs on which part of the project, by id. */
export interface CardsView {
  /** Per milestone of the plan. */
  milestones: Record<string, Attached>;
  /** Examples and checks for the whole project. */
  project: Attached & { checks: CheckLine };
  areas: Array<
    Area & {
      checks: CheckLine;
      /** Changed since the base, without the files of a milestone. */
      changedFiles: string[];
    }
  >;
}

export interface CardsInput extends Pick<WorkbenchSnapshot, "nodes" | "examples" | "git"> {
  rules: Rule[];
  /** What the owner called areas is among them. */
  events: JournalEvent[];
  /** Neither withdrawn nor settled. */
  deadEnds: AttemptEvent[];
}

function listAttachments(input: CardsInput): Attachment[] {
  const { nodes, examples = [], rules, events, deadEnds } = input;
  const ownerOf = (example: ExampleView) => nodes.find((node) => isMadeFor(example, node))?.id;
  const proposedAt = new Map<string, string>();
  for (const event of events) {
    if (event.kind === "example" && !proposedAt.has(event.exampleId)) {
      proposedAt.set(event.exampleId, event.at);
    }
  }
  return [
    ...rules.filter(isInForce).map(({ ruleId, current, versions }) => ({
      kind: "rule" as const,
      id: ruleId,
      paths: current.paths,
      at: versions[0]?.at,
    })),
    ...deadEnds.map(({ id, files, nodeId, at }) => ({
      kind: "deadEnd" as const,
      id,
      paths: files,
      nodeId,
      at,
    })),
    ...examples.map((example) => ({
      kind: "example" as const,
      id: example.exampleId,
      paths: example.paths,
      nodeId: ownerOf(example),
      at: proposedAt.get(example.exampleId),
    })),
  ];
}

const layOut = (input: CardsInput, files: string[]): CardLayout =>
  layOutCards({
    attachments: listAttachments(input),
    milestones: input.nodes,
    areaEvents: input.events.flatMap((event) => (event.kind === "area" ? [event] : [])),
    files,
  });

/**
 * Whether something names files that belong to no milestone. Only then does it take the list of all
 * files to say where it hangs, and reading that list asks git.
 */
export function needsFileList(input: CardsInput): boolean {
  const { milestones } = layOut(input, []);
  const taken = new Set(
    Array.from(milestones.values()).flatMap(({ rules, deadEnds, examples }) => [
      ...rules,
      ...deadEnds,
      ...examples,
    ]),
  );
  return listAttachments(input).some(({ id, paths }) => paths.length > 0 && !taken.has(id));
}

export function viewCards(input: CardsInput, files: string[]): CardsView {
  const { nodes, examples = [], git } = input;
  const { milestones, project, areas } = layOut(input, files);
  const checksOf = (attached: Attached) =>
    checkLineOfExamples(examples.filter(({ exampleId }) => attached.examples.includes(exampleId)));
  const isPlanned = matcherOf(nodes.flatMap(({ expectedFiles }) => expectedFiles));
  const changed = git.files.map((file) => file.path).filter((file) => !isPlanned(file));
  return {
    milestones: Object.fromEntries(milestones),
    project: { ...project, checks: checksOf(project) },
    areas: areas.map((area) => ({
      ...area,
      checks: checksOf(area.attached),
      changedFiles: changed.filter(matcherOf(area.paths)),
    })),
  };
}
