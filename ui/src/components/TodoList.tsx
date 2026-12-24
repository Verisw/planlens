import type React from "react";
import { Fragment, useState } from "react";
import { changeExamples, isOutdated } from "../exampleChanges";
import { type ExampleChoice, isTicked, listWaiting } from "../examples";
import { describeItem, fill, groupRows, type ItemText, isPendingWording, type Row } from "../home";
import { getDemoOptionLabel, type Locale, MESSAGES, type Messages } from "../i18n";
import type { RuleDesk } from "../ruleTable";
import { type DraftedNode, describeNode } from "../statusLines";
import type {
  AssumptionState,
  AttentionItem,
  DispatchOutcome,
  ExampleView,
  NodeSignoffAction,
  ReconciledNode,
  ReviewDecision,
  WorkbenchSnapshot,
} from "../types";
import { FoldSection, Rows } from "./HomeParts";
import { MAIN_BUTTON, SMALL_BUTTON } from "./JournalPanel";
import { PlanForm } from "./PlanOffer";
import { placeOf, RuleConflict } from "./RuleParts";
import { LookSteps, StateText } from "./StatusLines";

/**
 * What only the owner can do, each with the buttons that settle it.
 *
 * <TodoList now={attention.now} project={snapshot} desk={desk} … />
 */
export interface TodoListProps {
  now: AttentionItem[];
  /** With titles as they are shown. */
  project: Pick<WorkbenchSnapshot, "nodes" | "examples" | "lostVerdicts" | "mode">;
  desk: RuleDesk;
  apiBase: string;
  locale: Locale;
  drafted: ReadonlyMap<string, DraftedNode>;
  /** Answers that are not saved yet, by question. */
  answers: Record<string, ReviewDecision>;
  exampleChoices: Record<string, ExampleChoice>;
  verifyingNodeId: string | null;
  onOpenNode: (nodeId: string) => void;
  onOpenExample: (exampleId: string) => void;
  /** Opens the milestone with this verdict chosen, so that the owner looks before saving it. */
  onJudge: (nodeId: string, action: NodeSignoffAction) => void;
  onDecide: (decision: ReviewDecision) => Promise<void>;
  onRequestVerify: (node: ReconciledNode) => void;
  /** Opens where a task can be sent out again, for this milestone or for the project as a whole. */
  onSendAgain: (nodeId?: string) => void;
  onPlanRequested: (outcome: DispatchOutcome) => void;
  /** Puts away a lost verdict, or a task an AI did not do. */
  onPutAway: (id: string) => Promise<void>;
  onChanged: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

function TodoRow(props: {
  text: ItemText;
  onOpen?: () => void;
  /** At the end of the row; `below` is for what needs the whole width. */
  buttons?: React.ReactNode;
  below?: React.ReactNode;
}) {
  const { text, onOpen, buttons, below } = props;
  const { title, state, command, detail } = text;
  const titleClass = "title-4 min-w-0 break-words text-left text-[var(--pl-text-primary)]";
  return (
    <li className="space-y-3 px-4 py-3.5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            {onOpen ? (
              <button
                type="button"
                onClick={onOpen}
                className={`${titleClass} rounded underline-offset-4 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]`}
              >
                {title}
              </button>
            ) : (
              <span className={titleClass}>{title}</span>
            )}
            <StateText line={state} />
          </div>
          {(command || detail) && (
            <p className="caption-5 line-clamp-2 break-words text-[var(--pl-text-muted)] sm:line-clamp-1">
              {command && <code className="mr-3 text-[var(--pl-text-secondary)]">{command}</code>}
              {detail}
            </p>
          )}
        </div>
        {buttons && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{buttons}</div>}
      </div>
      {below}
    </li>
  );
}

const MoreNames = ({ text }: { text: string }) => (
  <p className="caption-5 break-words text-[var(--pl-text-muted)]">{text}</p>
);

const Button = (props: {
  label: string;
  onClick: () => void;
  isMain?: boolean;
  isDisabled?: boolean;
  isExpanded?: boolean;
  title?: string;
}) => (
  <button
    type="button"
    className={props.isMain ? MAIN_BUTTON : SMALL_BUTTON}
    disabled={props.isDisabled}
    aria-expanded={props.isExpanded}
    title={props.title}
    onClick={props.onClick}
  >
    {props.label}
  </button>
);

/** What several rows of one kind are called when they are folded into one. */
const FOLDED: Record<Row["kind"], keyof Messages> = {
  failing: "homeManyFailing",
  broken: "homeManyBroken",
  task: "homeManyTasks",
  wording: "homeManyWordings",
  decide: "homeManyDecisions",
  conflict: "homeManyConflicts",
  lost: "homeManyLost",
  review: "homeManyReviews",
};

const optionsOf = ({ options, optionDetails }: AssumptionState): string[] =>
  options ?? optionDetails?.map(({ option }) => option) ?? [];

export const TodoList: React.FC<TodoListProps> = (props) => {
  const { now, project, desk, apiBase, locale, drafted, verifyingNodeId, onChanged } = props;
  const { nodes, examples = [], mode } = project;
  const t = MESSAGES[locale];
  const canWrite = !mode.demo && !mode.readonly;
  /** What is being sent or run, by the item it belongs to. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [opened, setOpened] = useState<string | null>(null);

  const nodeOf = (id: string) => nodes.find((node) => node.id === id);
  const exampleOf = (id: string) => examples.find(({ exampleId }) => exampleId === id);

  const during = async (key: string, work: () => Promise<void>) => {
    setBusy((keys) => new Set([...keys, key]));
    await work();
    setBusy((keys) => new Set([...keys].filter((other) => other !== key)));
  };
  const change = (key: string, body: Parameters<typeof changeExamples>[1]) =>
    during(key, async () => {
      const { refusal } = await changeExamples({ apiBase, locale }, body);
      if (refusal) props.onToast("error", refusal.text);
      else props.onToast("success", t.rulesDoneToast);
      if (!refusal || isOutdated(refusal)) onChanged();
    });
  const run = (key: string, ids: string[]) =>
    during(key, async () => {
      const done = await changeExamples({ apiBase, locale }, { action: "run", ids });
      const ran = done.examples?.filter(({ exampleId }) => ids.includes(exampleId)) ?? [];
      const isFine = ran.length > 0 && ran.every(({ state }) => state === "passed");
      props.onToast(
        isFine ? "success" : "error",
        done.refusal?.text ?? (isFine ? t.homeRanPassed : t.homeRanFailed),
      );
      onChanged();
    });

  const runButton = (key: string, onClick: () => void, isRunning = busy.has(key)) =>
    canWrite && (
      <Button
        label={isRunning ? t.exRunning : t.exRunBtn}
        isDisabled={isRunning}
        onClick={onClick}
      />
    );

  /** Both wordings are in the row, so the owner can choose right there. */
  const wordingButtons = ({ exampleId: id, base }: ExampleView) =>
    canWrite && (
      <>
        <Button
          isMain
          label={t.exUseNewBtn}
          isDisabled={busy.has(id)}
          onClick={() => void change(id, { action: "confirm", items: [{ id, base }] })}
        />
        <Button
          label={t.exKeepOldBtn}
          isDisabled={busy.has(id)}
          onClick={() => void change(id, { action: "drop", id, base, what: "proposal" })}
        />
      </>
    );

  /** What is not saved yet is said the same way as on the card and in the details. */
  const withDraft = (nodeId: string, text: ItemText): ItemText => {
    const [node, draft] = [nodeOf(nodeId), drafted.get(nodeId)];
    const line = node && draft && describeNode(t, node, locale, draft).owner;
    return line ? { ...text, state: line } : text;
  };

  const decideRow = (item: AttentionItem & { kind: "decide" }, plain: ItemText) => {
    const { nodeId } = item;
    const text = withDraft(nodeId, plain);
    const open = () => props.onOpenNode(nodeId);
    const asked = nodeOf(nodeId)?.assumptionStates.filter(({ state }) => state === "pending") ?? [];
    const [question] = asked;
    const options = asked.length === 1 && question ? optionsOf(question) : [];
    if (!question || options.length === 0 || mode.readonly) {
      return (
        <TodoRow
          text={text}
          onOpen={open}
          buttons={<Button label={t.homeDecideBtn} onClick={open} />}
        />
      );
    }
    const { id: assumptionId, statementHash, recommended } = question;
    const labelOf = (option: string) => getDemoOptionLabel(option, mode.demo, locale);
    const chosen = props.answers[assumptionId]?.selectedOption;
    const state = { ...text.state, text: `${labelOf(chosen ?? "")}${t.ownerUnsaved}` };
    const choose = (option: string) =>
      during(nodeId, () =>
        props.onDecide({
          assumptionId,
          nodeId,
          statementHash,
          action: option === recommended ? "approve" : "override",
          selectedOption: option,
        }),
      );
    return (
      <TodoRow
        text={chosen ? { ...text, state } : text}
        onOpen={open}
        below={
          <div className="flex flex-wrap items-center gap-1.5">
            {options.map((option) => (
              <Button
                key={option}
                label={labelOf(option) + (option === recommended ? t.homeRecommended : "")}
                isDisabled={busy.has(nodeId)}
                onClick={() => void choose(option)}
              />
            ))}
          </div>
        }
      />
    );
  };

  const toRow = (item: AttentionItem) => {
    const text = describeItem(t, item, { ...project, rules: desk.table?.rules });
    switch (item.kind) {
      case "failing": {
        const { nodeId, culprits } = item;
        const node = nodeOf(nodeId);
        const open = () => props.onOpenNode(nodeId);
        const ids = examples
          .filter(({ label }) => culprits.includes(label))
          .map(({ exampleId }) => exampleId);
        const runAll = () => {
          if (node && culprits.length > ids.length) props.onRequestVerify(node);
          if (ids.length > 0) void run(nodeId, ids);
        };
        const isRunning = busy.has(nodeId) || verifyingNodeId === nodeId;
        return (
          <TodoRow
            key={nodeId}
            text={text}
            onOpen={open}
            buttons={
              <>
                <Button label={t.homeDetailsBtn} onClick={open} />
                {runButton(nodeId, runAll, isRunning)}
              </>
            }
            below={text.more && <MoreNames text={text.more} />}
          />
        );
      }
      case "broken": {
        const { exampleId } = item;
        const example = exampleOf(exampleId);
        const open = () => props.onOpenExample(exampleId);
        return (
          <TodoRow
            key={exampleId}
            text={text}
            onOpen={open}
            buttons={
              example && isPendingWording(example) ? (
                wordingButtons(example)
              ) : (
                <>
                  <Button label={t.homeDetailsBtn} onClick={open} />
                  {runButton(exampleId, () => void run(exampleId, [exampleId]))}
                </>
              )
            }
          />
        );
      }
      case "task": {
        const { requestId: id, nodeId, isPlan } = item;
        const isOpen = isPlan && opened === "plan";
        const sendAgain = () =>
          isPlan ? setOpened(isOpen ? null : "plan") : props.onSendAgain(nodeId);
        return (
          <TodoRow
            key={isPlan ? "plan" : id}
            text={text}
            onOpen={nodeId ? () => props.onOpenNode(nodeId) : undefined}
            buttons={
              canWrite && (
                <>
                  <Button
                    label={t.dispatchRetryBtn}
                    isExpanded={isPlan && isOpen}
                    onClick={sendAgain}
                  />
                  <Button
                    label={t.rulesSeenBtn}
                    isDisabled={busy.has(id)}
                    onClick={() => void during(id, () => props.onPutAway(id))}
                  />
                </>
              )
            }
            below={
              isOpen ? (
                <PlanForm
                  apiBase={apiBase}
                  locale={locale}
                  onSent={props.onPlanRequested}
                  onClose={() => setOpened(null)}
                />
              ) : (
                text.more && <MoreNames text={text.more} />
              )
            }
          />
        );
      }
      case "decide":
        return <Fragment key={item.nodeId}>{decideRow(item, text)}</Fragment>;
      case "conflict": {
        const rule = desk.table?.rules.find(({ ruleId }) => ruleId === item.ruleId);
        const isOpen =
          opened === item.ruleId || (rule && desk.draft?.key === placeOf.conflict(rule));
        return (
          <TodoRow
            key={item.ruleId}
            // Opened, both versions are below in full.
            text={isOpen ? { ...text, detail: undefined } : text}
            buttons={
              rule && (
                <Button
                  label={t.homeCompareBtn}
                  isExpanded={Boolean(isOpen)}
                  onClick={() => setOpened(isOpen ? null : item.ruleId)}
                />
              )
            }
            below={
              isOpen && rule && <RuleConflict rule={rule} desk={desk} canWrite={canWrite} t={t} />
            }
          />
        );
      }
      case "lost": {
        const { eventId } = item;
        return (
          <TodoRow
            key={eventId}
            text={text}
            buttons={
              canWrite && (
                <Button
                  label={t.lostHandledBtn}
                  isDisabled={busy.has(eventId)}
                  onClick={() => void during(eventId, () => props.onPutAway(eventId))}
                />
              )
            }
          />
        );
      }
      case "review": {
        const { nodeId, isRecheck } = item;
        const open = () => props.onOpenNode(nodeId);
        const node = nodeOf(nodeId);
        const waiting = canWrite && node ? listWaiting(examples, node) : [];
        const n = waiting.filter((one) => isTicked(one, props.exampleChoices[nodeId])).length;
        const accept = n > 0 ? fill(t.exAcceptWith, { n }) : t.signoffAcceptedBtn;
        return (
          <TodoRow
            key={nodeId}
            text={withDraft(nodeId, text)}
            onOpen={open}
            below={node?.look && <LookSteps steps={node.look} t={t} />}
            buttons={
              isRecheck ? (
                <Button label={t.homeLookAgainBtn} onClick={open} />
              ) : mode.readonly ? (
                <Button label={t.homeDetailsBtn} onClick={open} />
              ) : (
                <>
                  <Button label={accept} onClick={() => props.onJudge(nodeId, "accepted")} />
                  <Button
                    label={t.homeSendBackBtn}
                    onClick={() => props.onJudge(nodeId, "rework")}
                  />
                </>
              )
            }
          />
        );
      }
      case "example": {
        const { exampleId } = item;
        const example = exampleOf(exampleId);
        return (
          <TodoRow
            key={exampleId}
            text={text}
            onOpen={() => props.onOpenExample(exampleId)}
            buttons={example && wordingButtons(example)}
          />
        );
      }
    }
  };

  return (
    <Rows>
      {groupRows(now).map(({ kind, items, isFolded }) =>
        isFolded ? (
          <li key={kind} className="px-3 py-2">
            <FoldSection
              title={fill(t[FOLDED[kind]], { n: items.length })}
              note={
                (kind === "failing" || kind === "broken") && (
                  <StateText line={{ text: t.homeFailsNow, tone: "danger" }} />
                )
              }
              isSub
            >
              <ul className="divide-y divide-[var(--pl-border-subtle)]">{items.map(toRow)}</ul>
            </FoldSection>
          </li>
        ) : (
          items.map(toRow)
        ),
      )}
    </Rows>
  );
};
