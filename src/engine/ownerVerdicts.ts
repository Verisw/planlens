import {
  cleanDecisionValue,
  type DecisionEvent,
  findRetractions,
  type JournalEvent,
  type MilestoneEvent,
  ownRecords,
  type SignoffEvent,
} from "./journal.js";
import { quoteMemoryText } from "./memoryText.js";
import {
  type Blueprint,
  type BlueprintIteration,
  type CodeMoment,
  type EvidenceRun,
  hashStatement,
  type NodeSignoff,
  type ReviewDecision,
  type ReviewFile,
} from "./schema.js";

/** An answer that finished work may still contradict, although the plan no longer shows it. */
export interface OpenAnswer {
  nodeId: string;
  assumptionId: string;
  action: "override" | "reject";
  selectedOption?: string;
  note?: string;
  at: string;
  /** The question was removed or reworded. Otherwise the owner went back to the suggested answer. */
  isGone: boolean;
  /** See `ReviewDecision`. */
  files?: Record<string, string>;
  code?: CodeMoment;
}

/** What the owner asked to change in a milestone that is no longer in the plan. */
export interface LostVerdict {
  eventId: string;
  kind: "rework" | "reject";
  nodeId: string;
  /** The milestone's title, or the rejected statement. */
  title: string;
  note?: string;
  at: string;
}

export function describeLostVerdict(item: LostVerdict, zh: boolean): string {
  const what =
    item.kind === "rework"
      ? zh
        ? `打回了里程碑「${item.title}」`
        : `Sent back milestone "${item.title}"`
      : zh
        ? `驳回了「${item.title}」`
        : `Rejected "${item.title}"`;
  return `${what} (${item.nodeId})${item.note ? `${zh ? "：" : ": "}${item.note}` : ""}`;
}

export interface OwnerRecords {
  blueprint: Blueprint;
  review: ReviewFile | null;
  openAnswers: OpenAnswer[];
  lostVerdicts: LostVerdict[];
}

type Answer = Pick<DecisionEvent, "assumptionId" | "statementHash">;
export const questionKey = (answer: Answer): string =>
  `${answer.assumptionId}\n${answer.statementHash}`;

/** Something the owner decided, as opposed to a decision that lapsed with its question. */
export const isOwnerAnswer = (event: JournalEvent): event is DecisionEvent =>
  event.kind === "decision" && event.source === "human" && event.change !== "invalidated";

const isLater = (a: string | undefined, b: string | undefined): boolean =>
  Date.parse(a ?? "") > Date.parse(b ?? "");

const isSameChoice = (event: DecisionEvent, filed: ReviewDecision): boolean =>
  event.action === filed.action &&
  (event.selectedOption ?? "") === (cleanDecisionValue(filed).selectedOption ?? "");

/** What the code was like when the owner said something, which only the review file knows. */
const seenThen = ({ files, code }: Pick<NodeSignoff, "files" | "code">) => ({
  ...(files ? { files } : {}),
  ...(code ? { code } : {}),
});

/** The answer as the history has it, with what the code was like then. */
const decisionOf = (event: DecisionEvent, filed?: ReviewDecision): ReviewDecision => ({
  assumptionId: event.assumptionId,
  nodeId: event.nodeId,
  statementHash: event.statementHash,
  action: event.action,
  ...(event.selectedOption ? { selectedOption: event.selectedOption } : {}),
  ...(event.note ? { note: event.note } : {}),
  decidedAt: event.at,
  ...(filed?.decidedAt === event.at ? seenThen(filed) : {}),
});

/** The same for a verdict on a milestone. */
const signoffOf = (event: SignoffEvent, filed?: NodeSignoff): NodeSignoff => ({
  nodeId: event.nodeId,
  action: event.action,
  ...(event.note ? { note: event.note } : {}),
  ...(event.noteScope ? { noteScope: event.noteScope } : {}),
  updatedAt: event.at,
  ...(filed?.updatedAt === event.at ? seenThen(filed) : {}),
});

/** What a review file holds that counts on another computer only. It stays in the file. */
export interface Brought {
  decisions: ReviewDecision[];
  nodeSignoffs: NodeSignoff[];
  generalNotes?: string;
}

export const NOTHING_BROUGHT: Brought = { decisions: [], nodeSignoffs: [] };

/**
 * A verdict that only the repository holds, as told to the owner or to an agent. The words of a
 * stranger are for the owner to judge, and nothing an agent may follow.
 */
export function describeBrought(
  { action, note }: Pick<NodeSignoff, "action" | "note">,
  zh: boolean,
  isForAgent = false,
): string {
  // Nobody has to say it again: it was there, and that is all it claims here.
  if (action === "accepted") {
    return zh ? "仓库里记着验收过" : "the repository says it was accepted";
  }
  const words = !isForAgent && note?.trim() ? quoteMemoryText(note) : "";
  if (zh) {
    const waits = `仓库里记着打回过${words && `（${words}）`}，等${isForAgent ? "负责人" : "你"}在这台电脑上确认`;
    return isForAgent ? `已经做过；${waits}` : waits;
  }
  const who = isForAgent ? "the owner has" : "you have";
  const waits = `the repository says it was sent back${words && ` (${words})`}, which ${who} to confirm on this computer`;
  return isForAgent ? `built already; ${waits}` : waits;
}

/**
 * What counts of a review file that came with the repository, and the rest. Whoever wrote that is
 * not the owner of this computer, so only what the history here knows counts, in its words.
 */
export function splitReview(
  review: ReviewFile,
  events: JournalEvent[],
): { review: ReviewFile | null; brought: Brought } {
  const withdrawn = findRetractions(events);
  const said = events.filter(({ id }) => !withdrawn.has(id));
  /** The owner can say the same several times, and the file means one of them. */
  const find = <T extends JournalEvent>(proofs: T[], at: string | undefined): T | undefined =>
    proofs.find((event) => event.at === at) ?? proofs.at(-1);

  const brought: Brought = { decisions: [], nodeSignoffs: [] };
  const answers = said.filter(isOwnerAnswer);
  const decisions = review.decisions.flatMap((filed) => {
    const proofs = answers.filter(
      (event) => questionKey(event) === questionKey(filed) && isSameChoice(event, filed),
    );
    const proof = find(proofs, filed.decidedAt);
    if (!proof) brought.decisions.push(filed);
    return proof ? [decisionOf(proof, filed)] : [];
  });
  const verdicts = said.filter(isSignoff);
  const nodeSignoffs = (review.nodeSignoffs ?? []).flatMap((filed) => {
    const proofs = verdicts.filter(
      (event) => event.nodeId === filed.nodeId && event.action === filed.action,
    );
    const proof = find(proofs, filed.updatedAt);
    if (!proof) brought.nodeSignoffs.push(filed);
    return proof ? [signoffOf(proof, filed)] : [];
  });
  const text = review.generalNotes?.trim();
  const notes = said
    .flatMap((event) => (event.kind === "notes" ? [event] : []))
    .find((event) => event.text !== "" && event.text === text);
  if (text && !notes) brought.generalNotes = text;

  const times = [
    ...decisions.map(({ decidedAt }) => decidedAt!),
    ...nodeSignoffs.map(({ updatedAt }) => updatedAt),
    ...(notes ? [notes.at] : []),
  ];
  if (times.length === 0) return { review: null, brought };
  const { blueprintVersion, overallStatus } = review;
  const proven = {
    blueprintVersion,
    overallStatus,
    reviewedAt: times.reduce((latest, at) => (isLater(at, latest) ? at : latest)),
    decisions,
    nodeSignoffs,
    ...(notes ? { generalNotes: notes.text } : {}),
  };
  return { review: proven, brought };
}

/**
 * Anyone can edit the plan and review files, including the AI under review. What the owner said on
 * the review page is also in the project history, so the history decides where the two differ:
 * verdicts missing from the files are put back, and approvals nobody gave are left out.
 */
export function checkOwnerRecords(
  cwd: string,
  files: {
    blueprint: Blueprint;
    review: ReviewFile | null;
    /** Without them, an acceptance that was given too early counts. */
    runs?: EvidenceRun[];
  },
  events: JournalEvent[],
): OwnerRecords {
  const { blueprint, review, runs } = files;
  const own = ownRecords(cwd, events);
  // Taken back by the owner, or marked as handled.
  const closed = new Set(findRetractions(own).keys());
  for (const event of own) {
    if (event.kind === "seen") for (const id of event.targetIds) closed.add(id);
  }
  const planned = new Map(blueprint.nodes.map(({ id, title }) => [id, title]));

  const filed = review?.nodeSignoffs ?? [];
  const seen = runs ? filed.filter((item) => !wasTooEarly(item, runs, events)) : filed;
  const signoffs = checkSignoffs(seen, events, own, closed, planned);
  const answers = checkAnswers(blueprint, review?.decisions ?? [], events, own, closed);
  const accepted = new Map(
    signoffs.filter((item) => item.action === "accepted").map((item) => [item.nodeId, item]),
  );
  /** Accepted, with nothing the owner changed or rejected afterwards. */
  const isAcceptedNow = (nodeId: string): boolean => {
    const at = accepted.get(nodeId)?.updatedAt;
    if (!at) return false;
    const isSettled = (action: string, givenAt: string | undefined) =>
      action === "approve" || (givenAt ? isLater(at, givenAt) : action !== "reject");
    return (
      answers.decisions.every((d) => d.nodeId !== nodeId || isSettled(d.action, d.decidedAt)) &&
      answers.open.every((a) => a.nodeId !== nodeId || isSettled(a.action, a.at))
    );
  };

  const hasRecords = signoffs.length > 0 || answers.decisions.length > 0;
  const verdictIds = new Set(
    own.filter((event) => isSignoff(event) || isOwnerAnswer(event)).map((event) => event.id),
  );
  // Never earlier than what the review holds: a page showing it has seen all of that.
  const reviewedAt = [
    review?.reviewedAt,
    ...signoffs.map((item) => item.updatedAt),
    ...answers.decisions.map((item) => item.decidedAt),
    ...own
      .filter(
        (event) =>
          event.kind === "retract" && event.source === "human" && verdictIds.has(event.targetId),
      )
      .map((event) => event.at),
  ].reduce<string>(
    (latest, at) => (at && !(Date.parse(at) <= Date.parse(latest)) ? at : latest),
    "",
  );
  return {
    blueprint: checkBatches(blueprint, events, isAcceptedNow),
    review:
      review || hasRecords
        ? {
            ...(review ?? {
              blueprintVersion: blueprint.version,
              overallStatus: "changes_requested",
            }),
            reviewedAt,
            decisions: answers.decisions,
            ...(review?.nodeSignoffs || signoffs.length > 0 ? { nodeSignoffs: signoffs } : {}),
          }
        : null,
    openAnswers: answers.open.filter((item) => planned.has(item.nodeId)),
    lostVerdicts: findLostVerdicts(own, closed, planned),
  };
}

/**
 * Older versions also took a yes to work that nobody had begun, and stored an empty list with it.
 * What was built since then, the owner has never seen.
 */
function wasTooEarly(
  { nodeId, action, files, updatedAt }: NodeSignoff,
  runs: EvidenceRun[],
  events: JournalEvent[],
): boolean {
  if (action !== "accepted" || !files || Object.keys(files).length > 0) return false;
  const wasThere = (at: string) => !isLater(at, updatedAt);
  return !(
    runs.some((run) => run.nodeId === nodeId && wasThere(run.finishedAt)) ||
    events.some(
      (event) => event.kind === "example" && event.about?.nodeId === nodeId && wasThere(event.at),
    )
  );
}

const isSignoff = (event: JournalEvent): event is SignoffEvent => event.kind === "signoff";

const lastSignoffs = (own: JournalEvent[]): Map<string, SignoffEvent> =>
  new Map(own.filter(isSignoff).map((event) => [event.nodeId, event]));

function checkSignoffs(
  filed: NodeSignoff[],
  events: JournalEvent[],
  own: JournalEvent[],
  closed: Set<string>,
  /** The titles of the milestones, by id. */
  planned: Map<string, string>,
): NodeSignoff[] {
  const all = events.filter(isSignoff);
  const last = lastSignoffs(own);
  const checked = new Map<string, NodeSignoff>();
  for (const signoff of filed) {
    const record = last.get(signoff.nodeId);
    if (record && closed.has(record.id)) continue;
    // Filled in below from the record, which has the owner's own words and time.
    if (record?.action === "rework") continue;
    if (signoff.action === "rework") {
      checked.set(signoff.nodeId, signoff);
      continue;
    }
    // A copied project folder brings its sign-offs along; their records name the other worktree.
    const proof =
      record ??
      all.filter((event) => event.nodeId === signoff.nodeId && event.action === "accepted").at(-1);
    if (proof) {
      const isNewer = !(Date.parse(signoff.updatedAt) <= Date.parse(proof.at));
      checked.set(signoff.nodeId, {
        ...signoff,
        ...(isNewer ? { updatedAt: proof.at } : {}),
        // An id can be given to another milestone later.
        ...(proof.title === planned.get(signoff.nodeId) ? { isRecorded: true } : {}),
      });
    } else if (all.length === 0 || isLater(all[0]?.at, signoff.updatedAt)) {
      // Given before sign-offs were kept in the history.
      checked.set(signoff.nodeId, signoff);
    }
  }
  for (const [nodeId, record] of last) {
    if (record.action !== "rework" || closed.has(record.id)) continue;
    if (!planned.has(nodeId) || checked.has(nodeId)) continue;
    const same = filed.find((item) => item.nodeId === nodeId && item.updatedAt === record.at);
    checked.set(nodeId, signoffOf(record, same));
  }
  return [...checked.values()];
}

function checkAnswers(
  blueprint: Blueprint,
  filed: ReviewDecision[],
  events: JournalEvent[],
  own: JournalEvent[],
  closed: Set<string>,
): { decisions: ReviewDecision[]; open: OpenAnswer[] } {
  const known = events.filter(isOwnerAnswer);
  const given = new Map<string, DecisionEvent[]>();
  const lastByQuestion = new Map<string, DecisionEvent>();
  for (const event of own.filter(isOwnerAnswer)) {
    given.set(questionKey(event), [...(given.get(questionKey(event)) ?? []), event]);
    lastByQuestion.set(event.assumptionId, event);
  }

  const asked = new Set<string>();
  const decisions: ReviewDecision[] = [];
  const open: OpenAnswer[] = [];
  for (const node of blueprint.nodes) {
    for (const { id, statement, recommended } of node.assumptions ?? []) {
      const question = { assumptionId: id, statementHash: hashStatement(statement) };
      const key = questionKey(question);
      asked.add(key);
      const inFile = filed.filter((item) => questionKey(item) === key).at(-1);
      const history = given.get(key) ?? [];
      const last = history.at(-1);
      if (!last) {
        const isKnown =
          known.length === 0 ||
          known.some(
            (event) => inFile && questionKey(event) === key && isSameChoice(event, inFile),
          );
        if (inFile && isKnown) decisions.push(inFile);
        continue;
      }
      if (closed.has(last.id)) continue;
      if (inFile && isSameChoice(last, inFile)) {
        const isUndated = inFile.action === "reject" && !inFile.decidedAt;
        decisions.push(isUndated ? { ...inFile, decidedAt: last.at } : inFile);
      } else if (inFile || last.action !== "approve") {
        decisions.push({ ...decisionOf(last), nodeId: node.id });
      }
      // Going back to the suggested answer changes finished work just as leaving it did.
      const before = history.map((event) => event.action !== "approve").lastIndexOf(true);
      const wentBack = before >= 0 ? history[before + 1] : undefined;
      if (wentBack) {
        const selectedOption = wentBack.selectedOption ?? recommended;
        open.push({
          nodeId: node.id,
          assumptionId: id,
          action: "override",
          ...(selectedOption ? { selectedOption } : {}),
          ...(wentBack.note ? { note: wentBack.note } : {}),
          at: wentBack.at,
          isGone: false,
          ...(inFile?.decidedAt === wentBack.at ? seenThen(inFile) : {}),
        });
      }
    }
  }
  for (const last of lastByQuestion.values()) {
    if (last.action === "approve" || closed.has(last.id) || asked.has(questionKey(last))) continue;
    open.push({
      nodeId: last.nodeId,
      assumptionId: last.assumptionId,
      action: last.action,
      ...(last.selectedOption ? { selectedOption: last.selectedOption } : {}),
      ...(last.note ? { note: last.note } : {}),
      at: last.at,
      isGone: true,
    });
  }
  // Answers to questions that changed stay, so the page can say how many no longer apply.
  decisions.push(...filed.filter((item) => !asked.has(questionKey(item))));
  return { decisions, open };
}

/** A milestone is delivered when its batch was recorded with it, or while it is accepted. */
function checkBatches(
  blueprint: Blueprint,
  events: JournalEvent[],
  isAcceptedNow: (nodeId: string) => boolean,
): Blueprint {
  if (!blueprint.iterations?.length) return blueprint;
  const planned = new Set(blueprint.nodes.map((node) => node.id));
  const isRecordOf =
    (batch: BlueprintIteration) =>
    (event: JournalEvent): event is MilestoneEvent =>
      event.kind === "milestone" &&
      event.iterationId === batch.id &&
      Date.parse(event.at) === Date.parse(batch.deliveredAt);
  const holdsById = new Map(
    blueprint.iterations.map((batch) => {
      const record = events.filter(isRecordOf(batch)).at(-1);
      return [batch.id, record ? (id: string) => record.nodeIds.includes(id) : isAcceptedNow];
    }),
  );
  return {
    ...blueprint,
    nodes: blueprint.nodes.map((node) => {
      const holds = node.iterationId ? holdsById.get(node.iterationId) : undefined;
      if (!holds || holds(node.id)) return node;
      const { iterationId: _, ...rest } = node;
      return rest;
    }),
    iterations: blueprint.iterations.flatMap((batch) => {
      const holds = holdsById.get(batch.id);
      // Milestones that left the plan stay listed: the batch is part of the project's past.
      const nodeIds = batch.nodeIds.filter((id) => !planned.has(id) || holds?.(id));
      return nodeIds.length > 0 || batch.nodeIds.length === 0 ? [{ ...batch, nodeIds }] : [];
    }),
  };
}

function findLostVerdicts(
  own: JournalEvent[],
  closed: Set<string>,
  planned: Map<string, string>,
): LostVerdict[] {
  const last = lastSignoffs(own);
  const lost: LostVerdict[] = [];
  for (const { id, action, nodeId, title, note, at } of last.values()) {
    if (action !== "rework" || planned.has(nodeId) || closed.has(id)) continue;
    lost.push({ eventId: id, kind: "rework", nodeId, title, ...(note ? { note } : {}), at });
  }
  const answers = new Map(
    own.filter(isOwnerAnswer).map((event) => [event.assumptionId, event] as const),
  );
  for (const { id, action, nodeId, statement, note, at } of answers.values()) {
    if (action !== "reject" || planned.has(nodeId) || closed.has(id)) continue;
    const signoff = last.get(nodeId);
    if (signoff?.action === "accepted" && isLater(signoff.at, at)) continue;
    lost.push({
      eventId: id,
      kind: "reject",
      nodeId,
      title: statement,
      ...(note ? { note } : {}),
      at,
    });
  }
  return lost.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
