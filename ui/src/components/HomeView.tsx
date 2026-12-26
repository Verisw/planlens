import type React from "react";
import { useEffect, useState } from "react";
import type { ExampleChoice } from "../examples";
import {
  attentionOf,
  cardsOf,
  describeAgo,
  describeStanding,
  fill,
  groupCards,
  isInWork,
  lastCheckedAt,
} from "../home";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import { planRerun, type RerunProgress } from "../rerun";
import { fieldsFrom, type RuleDesk, useRuleTable } from "../ruleTable";
import { ask } from "../service";
import { checksOf, type DraftedNode } from "../statusLines";
import type {
  CardsView,
  DispatchOutcome,
  ExampleView,
  JournalResponse,
  NodeSignoffAction,
  ReconciledNode,
  ReviewDecision,
  WorkbenchSnapshot,
} from "../types";
import { AreaPanel, AttachedNotes } from "./AreaPanel";
import { BaselineSection } from "./BaselineSection";
import { ExampleCard } from "./ExampleCard";
import { FoldRow, FoldSection, Rows, Section } from "./HomeParts";
import { SMALL_BUTTON, TONE } from "./JournalPanel";
import { MilestoneCard, ModuleCards } from "./ModuleCards";
import { CrewSection, MapGapNote, WorkList } from "./OtherWork";
import { PlanOffer } from "./PlanOffer";
import {
  AddDeadEnd,
  DeadEndList,
  EditButton,
  ForgottenRequests,
  GoneRules,
  NoticedDeadEnds,
  OldNotes,
  placeOf,
  RecentChanges,
  RuleEditor,
  RuleList,
} from "./RuleParts";
import { SidePanel } from "./SidePanel";
import { StandingDot } from "./StatusLines";
import { TodoList } from "./TodoList";

/** What the panel on the right shows. For a milestone it is the one that is selected. */
export type Opened =
  /** `isSending`: with the box open that sends it out to an AI. */
  | { kind: "node"; isSending?: true }
  | { kind: "area"; id: string }
  | { kind: "project" }
  | { kind: "example"; id: string };

export interface HomeViewProps {
  snapshot: WorkbenchSnapshot;
  /** The milestones, with their texts as they are shown. */
  nodes: ReconciledNode[];
  examples: ExampleView[];
  drafted: ReadonlyMap<string, DraftedNode>;
  /** Answers that are not saved yet, by question. */
  answers: Record<string, ReviewDecision>;
  /** Which waiting examples go along when a milestone is accepted, by milestone. */
  exampleChoices: Record<string, ExampleChoice>;
  apiBase: string;
  locale: Locale;
  opened: Opened | null;
  onOpen: (opened: Opened) => void;
  onClose: () => void;
  onOpenNode: (nodeId: string) => void;
  /** The details of the selected milestone, to be drawn with its rules and dead ends in them. */
  inspector: {
    nodeId: string;
    title: string;
    draw: (attached: React.ReactNode) => React.ReactNode;
  } | null;
  onJudge: (nodeId: string, action: NodeSignoffAction) => void;
  onDecide: (decision: ReviewDecision) => Promise<void>;
  onRequestVerify: (node: ReconciledNode) => void;
  verifyingNodeId: string | null;
  onPutAway: (id: string) => Promise<void>;
  onSendAgain: (nodeId?: string) => void;
  /** Until when what is shown was how things are, while nobody can tell how they are now. */
  staleSince?: number;
  /** What is being checked without anybody having asked for it. */
  checking?: string;
  progress: RerunProgress | null;
  onRerun: () => void;
  onRebase: () => Promise<void>;
  onOpenContext: () => void;
  onOpenDelivery: () => void;
  onPlanRequested: (outcome: DispatchOutcome) => void;
  onChanged: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

/** The button that checks everything again, and how far that is, or the note in its place. */
function Rerun(props: {
  progress: RerunProgress | null;
  runningName: string;
  total: number;
  /** Examples that only run when the owner clicks on them. */
  leftOut: number;
  /** What is checked right now, or when it last was. */
  note: string;
  canRun: boolean;
  onStart: () => void;
  t: Messages;
}) {
  const { progress, runningName, total, leftOut, note, canRun, onStart, t } = props;
  const [isAsking, setIsAsking] = useState(false);
  if (progress) {
    const { done, total: all } = progress;
    return (
      <div role="status" className="w-full space-y-1.5 sm:w-72">
        <p className="caption-5 truncate text-[var(--pl-text-muted)] tabular-nums">
          {fill(t.rerunRunning, { done, all })}
          <span className="ml-2 text-[var(--pl-text-faint)]">{runningName}</span>
        </p>
        <div className="h-1 overflow-hidden rounded-full bg-[var(--pl-surface-active)]">
          <div
            className="h-full rounded-full bg-[var(--pl-accent)] transition-[width] duration-500"
            style={{ width: `${Math.round((100 * done) / Math.max(1, all))}%` }}
          />
        </div>
      </div>
    );
  }
  const button = (label: string, onClick: () => void) => (
    <button type="button" className={SMALL_BUTTON} onClick={onClick}>
      {label}
    </button>
  );
  const question =
    fill(t.rerunAsk, { n: total }) + (leftOut > 0 ? fill(t.rerunLeftOut, { n: leftOut }) : "");
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5">
      <span
        className={`caption-5 max-w-80 text-[var(--pl-text-faint)] ${isAsking ? "" : "truncate"}`}
        title={isAsking ? undefined : note}
      >
        {isAsking ? question : note}
      </span>
      {canRun && total > 0 && !isAsking && button(t.rerunBtn, () => setIsAsking(true))}
      {isAsking && (
        <span className="flex gap-1.5">
          {button(t.rerunStart, () => {
            setIsAsking(false);
            onStart();
          })}
          {button(t.cancel, () => setIsAsking(false))}
        </span>
      )}
    </div>
  );
}

/** What agents changed and what may have been missed. It can wait, so it is folded. */
function Later(
  props: Pick<
    HomeViewProps,
    "snapshot" | "examples" | "apiBase" | "locale" | "onChanged" | "onToast"
  > & { desk: RuleDesk; canWrite: boolean },
) {
  const { snapshot, examples, desk, canWrite, apiBase, locale, onChanged, onToast } = props;
  const t = MESSAGES[locale];
  const { ruleChanges, forgotten, deadEnds, examples: guarding } = attentionOf(snapshot).later;
  const { table, draft, isBusy } = desk;
  const noticed = table?.deadEnds.filter(({ unconfirmed }) => unconfirmed) ?? [];
  const guards = examples.filter(({ exampleId }) => guarding.includes(exampleId));
  const count =
    guards.length +
    (table
      ? table.recent.length + table.forgotten.length + noticed.length
      : ruleChanges.length + forgotten.length + deadEnds.length);
  if (count === 0) return null;
  const part = { desk, canWrite, t };
  const seeAll = () =>
    void desk.act("/api/rules", {
      action: "seen",
      versionIds: table?.recent.flatMap(({ versionIds }) => versionIds),
    });
  const places = [
    ...(table?.recent ?? []).map(placeOf.recent),
    ...(table?.forgotten ?? []).map(placeOf.forgotten),
  ];
  return (
    <FoldSection
      title={t.homeLater}
      count={count}
      holdsDraft={draft !== null && places.includes(draft.key)}
    >
      {!table && <div className="skeleton-block h-24 rounded-2xl" aria-hidden="true" />}
      {table && (
        <div className="space-y-6">
          {table.recent.length > 0 && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <h3 className="title-4 text-[var(--pl-text-secondary)]">{t.rulesRecentTitle}</h3>
                {canWrite && table.recent.length > 1 && (
                  <button type="button" className={SMALL_BUTTON} disabled={isBusy} onClick={seeAll}>
                    {t.homeSeenAllBtn}
                  </button>
                )}
              </div>
              <RecentChanges items={table.recent} {...part} />
            </div>
          )}
          {table.forgotten.length > 0 && (
            <div className="space-y-3">
              <h3 className="title-4 px-1 text-[var(--pl-text-secondary)]">
                {t.rulesForgottenTitle}
              </h3>
              <ForgottenRequests items={table.forgotten} {...part} />
            </div>
          )}
          {noticed.length > 0 && (
            <div className="space-y-3">
              <h3 className="title-4 px-1 text-[var(--pl-text-secondary)]">{t.homeNoticedTitle}</h3>
              <NoticedDeadEnds items={noticed} {...part} />
            </div>
          )}
          {guards.length > 0 && (
            <div className="space-y-3">
              <h3 className="title-4 px-1 text-[var(--pl-text-secondary)]">
                {t.homeGuardsTitle}
                <span className="caption-5 ml-3 font-normal text-[var(--pl-text-faint)]">
                  {t.homeGuardsNote}
                </span>
              </h3>
              <Rows>
                {guards.map((example) => (
                  <FoldRow
                    key={example.exampleId}
                    title={example.title}
                    meta={example.isBroken && <span>{t.homeDoubtful}</span>}
                  >
                    <ExampleCard
                      example={example}
                      {...{ apiBase, locale, canWrite, onChanged, onToast }}
                    />
                  </FoldRow>
                ))}
              </Rows>
            </div>
          )}
        </div>
      )}
    </FoldSection>
  );
}

/** How to run PlanLens here, as long as no AI tool is connected. Only asked for where it helps. */
function useMissingHooks(isNeeded: boolean, apiBase: string, locale: Locale): string | undefined {
  const [command, setCommand] = useState<string | undefined>();
  useEffect(() => {
    if (!isNeeded) return;
    let isGone = false;
    ask<JournalResponse>({ apiBase, locale }, "/api/journal")
      .then(({ delivery: tools = [] }) => {
        const isMissing = tools.every(({ installed }) => !installed);
        if (!isGone && isMissing) setCommand(tools[0]?.installCommand.split(" hook install")[0]);
      })
      // The page is of use without it, and the dialog with the journal says what is wrong.
      .catch(() => undefined);
    return () => {
      isGone = true;
    };
  }, [isNeeded, apiBase, locale]);
  return command;
}

export const HomeView: React.FC<HomeViewProps> = (props) => {
  const { snapshot, nodes, examples, drafted, apiBase, locale, opened, progress } = props;
  const { onChanged, onToast, onClose, staleSince, checking } = props;
  const t = MESSAGES[locale];
  const isStale = staleSince !== undefined;
  const { mode, git } = snapshot;
  const canWrite = !mode.demo && !mode.readonly;
  const desk = useRuleTable({ apiBase, locale, refreshKey: snapshot, onToast, onChanged });
  const { table, draft } = desk;

  const { now } = attentionOf(snapshot);
  const cards = cardsOf(snapshot);
  const groups = groupCards(nodes, cards);
  const lines = [...nodes.map(checksOf), ...groups.others.map(({ checks }) => checks)];
  const { text, tone } = describeStanding(now, lines, locale, snapshot);
  // Read before anything else, so it must not sound like now.
  const said = isStale
    ? fill(t.homeStandingAgo, {
        ago: describeAgo(t, new Date(staleSince).toISOString(), locale),
        text,
      })
    : text;
  const checkedAt = lastCheckedAt(nodes, examples);
  const isOutdated = lines.some(({ level, isEarlier }) => level === "changed" || isEarlier);
  const ago = checkedAt && describeAgo(t, checkedAt, locale);
  const checked = ago && fill(isOutdated ? t.homeCheckedBefore : t.homeChecked, { ago });
  const note = checking && !isStale ? fill(t.checkingNow, { name: checking }) : (checked ?? "");
  // Checks of work nobody has begun have nothing to find out.
  const hasStarted = lines.some(({ level }) => level !== "not-started");
  const runningNode = nodes.find(({ id }) => id === progress?.nodeId);
  const { total, leftOut } = planRerun(nodes, examples);

  const rules = table?.rules ?? [];
  const inForce = rules.filter(({ isInForce }) => isInForce);
  const gone = rules.filter(
    ({ isInForce, current }) => !isInForce && current.status !== "suggested",
  );
  const deadEnds = table?.deadEnds.filter(({ unconfirmed }) => !unconfirmed) ?? [];
  const oldLessons = table?.oldLessons ?? [];
  const hasNothing =
    table !== null &&
    groups.isEmpty &&
    now.length === 0 &&
    draft === null &&
    [rules, table.deadEnds, table.forgotten, oldLessons].every(({ length }) => length === 0);
  const hookCommand = useMissingHooks(hasNothing && canWrite, apiBase, locale);
  const part = { desk, canWrite, t };

  // The row an editor was opened on can disappear in a reload; what was typed must not.
  const places = new Set<string>([
    placeOf.add,
    ...(table?.recent ?? []).map(placeOf.recent),
    ...(table?.forgotten ?? []).map(placeOf.forgotten),
    ...rules.filter(({ conflicts }) => conflicts.length > 0).map(placeOf.conflict),
    ...inForce.map(placeOf.rule),
    ...oldLessons.map(placeOf.lesson),
  ]);
  const isHomeless = draft !== null && !places.has(draft.key);

  const notes = (attached: CardsView["milestones"][string] | undefined) =>
    attached && (
      <AttachedNotes
        attached={attached}
        desk={desk}
        examples={examples}
        violations={snapshot.ruleViolations ?? []}
        canWrite={canWrite}
        locale={locale}
      />
    );
  const details = ((): { label: string; content: React.ReactNode } | null => {
    if (!opened) return null;
    const shared = {
      desk,
      examples,
      violations: snapshot.ruleViolations ?? [],
      canWrite,
      locale,
      apiBase,
      onChanged,
      onToast,
    };
    switch (opened.kind) {
      case "node": {
        const { inspector } = props;
        if (!inspector) return null;
        const attached = cards.milestones[inspector.nodeId];
        return { label: inspector.title, content: inspector.draw(notes(attached)) };
      }
      case "area": {
        const area = cards.areas.find(({ id }) => id === opened.id);
        if (!area) return null;
        const { name, paths, attached, checks, changedFiles } = area;
        const files = git.files.filter(({ path }) => changedFiles.includes(path));
        const own = { id: `area:${area.id}`, name, paths, attached, checks, changedFiles: files };
        return { label: name, content: <AreaPanel key={area.id} {...shared} {...own} /> };
      }
      case "project": {
        const own = { id: "project", name: t.homeWholeProject, paths: [], changedFiles: [] };
        const { checks } = cards.project;
        return {
          label: own.name,
          content: <AreaPanel {...shared} {...own} attached={cards.project} checks={checks} />,
        };
      }
      case "example": {
        const example = examples.find(({ exampleId }) => exampleId === opened.id);
        if (!example) return null;
        return {
          label: `${t.exTitle} ${example.label}`,
          content: (
            <div className="workbench-scroll h-full overflow-y-auto pr-1 pb-4">
              <ExampleCard key={example.exampleId} example={example} {...shared} />
            </div>
          ),
        };
      }
    }
  })();
  // What it showed is gone, for example because the owner took it away.
  const isGone = opened !== null && details === null;
  useEffect(() => {
    if (isGone) onClose();
  }, [isGone, onClose]);

  const hasPlan = nodes.length > 0;
  const { existing } = groups;
  // When it was asked for in vain, the list at the top holds the same.
  const isInList = now.some((item) => item.kind === "task" && item.isPlan);
  const { otherWork = [], crews = [], mapGap } = snapshot;
  const led = new Map(
    crews.map(({ lead }) => [lead, otherWork.filter(({ crew }) => crew === lead)]),
  );
  const running = otherWork.filter((item) => isInWork(item) && !led.has(item.crew ?? ""));
  const unmerged = otherWork.filter((item) => !isInWork(item));
  const canAsk = canWrite && !isInList;
  const offer = (canAsk || mapGap) && (
    <div className="space-y-2">
      {mapGap && <MapGapNote gap={mapGap} nodes={nodes} locale={locale} />}
      {canAsk && (
        <PlanOffer
          apiBase={apiBase}
          locale={locale}
          isPlanning={snapshot.live?.isPlanning === true}
          isAgain={existing.length > 0}
          isBehind={mapGap !== undefined}
          onSent={props.onPlanRequested}
        />
      )}
    </div>
  );
  const baseline = !mode.demo && (
    <BaselineSection
      isAlone={groups.isEmpty}
      startsOpen={groups.open.length + groups.done.length === 0}
      cards={existing.map((node) => (
        <MilestoneCard
          key={node.id}
          node={node}
          draft={drafted.get(node.id)}
          attached={cards.milestones[node.id]}
          locale={locale}
          onOpen={() => props.onOpenNode(node.id)}
        />
      ))}
      offer={!hasNothing && offer}
      apiBase={apiBase}
      locale={locale}
      canWrite={canWrite}
      git={git}
      examples={examples}
      onRebase={props.onRebase}
      onChanged={onChanged}
      onToast={onToast}
    />
  );
  const warnings = [
    ...(table?.warnings ?? []),
    ...(table && desk.loadError && !isStale ? [desk.loadError] : []),
  ];

  return (
    <>
      <div
        inert={details !== null}
        className="workbench-scroll h-full overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div className="mx-auto max-w-[1100px] space-y-8 px-4 pt-7 pb-16 sm:px-6">
          <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
            <h1 className="flex min-w-0 items-start gap-3 text-xl font-semibold tracking-tight text-[var(--pl-text-primary)] sm:text-2xl">
              <StandingDot tone={isStale && tone === "success" ? "neutral" : tone} />
              <span className="min-w-0">{said}</span>
            </h1>
            <Rerun
              progress={progress}
              runningName={runningNode?.title ?? progress?.message ?? ""}
              total={total}
              leftOut={leftOut}
              note={note}
              canRun={canWrite && hasStarted}
              onStart={props.onRerun}
              t={t}
            />
          </header>

          {snapshot.codeGap && (
            <p className={`caption-4 break-words rounded-2xl border px-4 py-3 ${TONE.warn}`}>
              {snapshot.codeGap.reason
                ? fill(t.homeCodeUnreadable, { reason: snapshot.codeGap.reason })
                : fill(t.homeFilesUnreadable, { files: snapshot.codeGap.files.join(", ") })}
            </p>
          )}

          {now.length > 0 && (
            <Section title={t.homeNow} count={now.length}>
              <TodoList
                now={now}
                project={{ nodes, examples, lostVerdicts: snapshot.lostVerdicts, mode }}
                desk={desk}
                apiBase={apiBase}
                locale={locale}
                drafted={drafted}
                answers={props.answers}
                exampleChoices={props.exampleChoices}
                verifyingNodeId={props.verifyingNodeId}
                onOpenNode={props.onOpenNode}
                onOpenExample={(id) => props.onOpen({ kind: "example", id })}
                onJudge={props.onJudge}
                onDecide={props.onDecide}
                onRequestVerify={props.onRequestVerify}
                onSendAgain={props.onSendAgain}
                onPlanRequested={props.onPlanRequested}
                onPutAway={props.onPutAway}
                onChanged={onChanged}
                onToast={onToast}
              />
            </Section>
          )}

          <Later {...{ snapshot, examples, desk, canWrite, apiBase, locale, onChanged, onToast }} />

          {hasNothing && (
            <section className="space-y-4">
              <p className="body-3 max-w-2xl text-[var(--pl-text-secondary)]">{t.homeEmpty}</p>
              {offer}
              {hookCommand && (
                <p className="body-6 max-w-2xl text-[var(--pl-text-muted)]">
                  {t.homeHooks}{" "}
                  <code className="break-all text-[var(--pl-text-primary)] select-all">
                    {hookCommand} hook install
                  </code>
                </p>
              )}
              {canWrite && (
                <EditButton
                  desk={desk}
                  label={t.homeFirstRule}
                  draft={{ key: placeOf.add, whole: true, start: fieldsFrom() }}
                  t={t}
                />
              )}
            </section>
          )}

          {crews.map((crew) => (
            <CrewSection
              key={crew.lead}
              crew={crew}
              work={(led.get(crew.lead) ?? []).filter(isInWork)}
              nodes={nodes}
              locale={locale}
            />
          ))}
          {running.length > 0 && (
            <Section title={t.workTitle} count={running.length}>
              <WorkList work={running} nodes={nodes} locale={locale} />
            </Section>
          )}
          {unmerged.length > 0 && (
            <Section
              title={t.workWaitingTitle}
              count={unmerged.length}
              action={<span className="caption-5 text-[var(--pl-text-faint)]">{t.workNote}</span>}
            >
              <WorkList work={unmerged} nodes={nodes} locale={locale} />
            </Section>
          )}

          {groups.isEmpty ? (
            baseline
          ) : (
            <Section title={t.homeModules}>
              <div className="space-y-6">
                <ModuleCards
                  groups={groups}
                  cards={cards}
                  drafted={drafted}
                  desk={desk}
                  apiBase={apiBase}
                  locale={locale}
                  canWrite={canWrite}
                  onOpenNode={props.onOpenNode}
                  onOpenArea={(id) => props.onOpen({ kind: "area", id })}
                  onOpenProject={() => props.onOpen({ kind: "project" })}
                />
                {baseline}
              </div>
            </Section>
          )}

          {!hasNothing && (
            <>
              <Section
                title={t.homeRulesTitle}
                count={table ? inForce.length : undefined}
                action={
                  canWrite &&
                  table && (
                    <EditButton
                      desk={desk}
                      label={t.rulesAddBtn}
                      draft={{ key: placeOf.add, whole: true, start: fieldsFrom() }}
                      t={t}
                    />
                  )
                }
              >
                {!table && desk.loadError && (
                  <div
                    className={`caption-4 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${TONE.warn}`}
                  >
                    <span role="alert">{fill(t.homeRulesFailed, { why: desk.loadError })}</span>
                    <button type="button" className={SMALL_BUTTON} onClick={desk.reload}>
                      {t.retry}
                    </button>
                  </div>
                )}
                {!table && !desk.loadError && (
                  <div className="skeleton-block h-28 rounded-2xl" aria-hidden="true" />
                )}
                {warnings.map((warning) => (
                  <p
                    key={warning}
                    role="alert"
                    className={`caption-4 break-words rounded-2xl border px-4 py-3 ${TONE.warn}`}
                  >
                    {warning}
                  </p>
                ))}
                {isHomeless && (
                  <div className="space-y-2">
                    <h3 className="title-4 px-1 text-[var(--pl-text-secondary)]">
                      {t.rulesUnsavedTitle}
                    </h3>
                    <RuleEditor desk={desk} t={t} />
                  </div>
                )}
                {draft?.key === placeOf.add && <RuleEditor desk={desk} t={t} />}
                {table && inForce.length === 0 && (
                  <p className="caption-5 px-1 text-[var(--pl-text-muted)]">{t.rulesEmpty}</p>
                )}
                {inForce.length > 0 && (
                  <RuleList
                    rules={inForce}
                    examples={examples}
                    violations={snapshot.ruleViolations ?? []}
                    {...part}
                  />
                )}
                {gone.length > 0 && (
                  <FoldSection isSub title={t.rulesGoneTitle} count={gone.length}>
                    <GoneRules rules={gone} t={t} />
                  </FoldSection>
                )}
              </Section>

              {table && (canWrite || deadEnds.length > 0) && (
                <FoldSection title={t.rulesDeadEndsTitle} count={deadEnds.length}>
                  {deadEnds.length > 0 && <DeadEndList items={deadEnds} {...part} />}
                  {canWrite && <AddDeadEnd apiBase={apiBase} desk={desk} t={t} />}
                </FoldSection>
              )}

              {oldLessons.length > 0 && (
                <FoldSection
                  title={t.rulesOldTitle}
                  count={oldLessons.length}
                  holdsDraft={oldLessons.some((item) => placeOf.lesson(item) === draft?.key)}
                >
                  <OldNotes items={oldLessons} {...part} />
                </FoldSection>
              )}
            </>
          )}

          <footer className="flex flex-wrap gap-1.5 border-t border-[var(--pl-border-subtle)] pt-5">
            <button type="button" className={SMALL_BUTTON} onClick={props.onOpenContext}>
              {t.homeContextBtn}
            </button>
            {hasPlan && (
              <button type="button" className={SMALL_BUTTON} onClick={props.onOpenDelivery}>
                {t.deliveryOpenBtn}
              </button>
            )}
          </footer>
        </div>
      </div>

      {details && (
        <SidePanel label={details.label} closeLabel={t.homeClosePanel} onClose={onClose}>
          {details.content}
        </SidePanel>
      )}
    </>
  );
};
