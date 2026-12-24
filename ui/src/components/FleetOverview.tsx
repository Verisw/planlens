import type React from "react";
import { useMemo, useState } from "react";
import { countBroken, isBroken, nameOf, placeOf } from "../fleet";
import { describeOffGuard, nameTogether } from "../home";
import { getHumanStateLabel, type Locale, MESSAGES, type Messages } from "../i18n";
import { describeServerError, type ServerError } from "../serverErrors";
import { fill, joinNames } from "../statusLines";
import {
  type FleetAttentionItem,
  type FleetServerStatus,
  HUMAN_STATE_META,
  type HumanNodeState,
  NODE_STATUS_META,
} from "../types";
import { AlertTriangleIcon, ArrowRightIcon, BellIcon, CheckIcon, PlusIcon } from "./Icons";
import { StateText } from "./StatusLines";

export interface FleetOverviewProps {
  fleet: FleetServerStatus[];
  activeWorkspaceId: string | null;
  notifyEnabled: boolean;
  onToggleNotify: () => void;
  onSelectWorkspace: (workspaceId: string, nodeId?: string) => void;
  onOpenLaunchProject?: () => void;
  onFocusInOrca?: (workspaceId: string) => void;
  onDetachWorkspace?: (workspaceId: string) => Promise<void> | void;
  locale: Locale;
}

function getActionPriority(item: FleetAttentionItem): number {
  if (isBroken(item)) return 0;
  if (item.kind === "task" || item.humanState === "needs_rework") return 1;
  if (item.humanState === "needs_decision" && !item.hasImplementation) return 2;
  return item.kind === "example" ? 4 : 3;
}

/** In the words of the home page, or by its stage when an older version sent it. */
function labelOf(item: FleetAttentionItem, locale: Locale) {
  const { kind, humanState, advice } = item;
  const t = MESSAGES[locale];
  switch (kind) {
    case "failing":
      return t.homeFailsNow;
    case "broken":
      return describeOffGuard(t, advice).text;
    case "task":
      return t.homeTask;
    case "decide":
      return t.ownerDecide;
    case "conflict":
      return t.rulesConflictBadge;
    case "lost":
      return t.homeLostRework;
    case "review":
      return t.ownerLook;
    case "example":
      return t.homeNewWording;
    default:
      return humanState === "human_accepted"
        ? t.homeFailsNow
        : getHumanStateLabel(humanState as HumanNodeState, locale);
  }
}

/** For a project nothing is known about right now. */
export const labelOfProblem = (t: Messages, { code }: ServerError): string =>
  code === "NO_ANSWER" ? t.fleetNoAnswer : t.fleetUnreadable;

const DANGER =
  "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]";
const WARN =
  "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]";
const NEUTRAL =
  "border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)]";

const Chip: React.FC<{ tone: string; children: React.ReactNode }> = ({ tone, children }) => (
  <span
    className={`caption-4 inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 whitespace-nowrap tabular-nums ${tone}`}
  >
    {children}
  </span>
);

const Tile: React.FC<{ label: string; count: number; tone?: string; note?: string }> = ({
  label,
  count,
  tone = "text-[var(--pl-text-primary)]",
  note,
}) => (
  <div className="studio-card min-w-0 rounded-2xl px-4 py-3.5">
    <div className="caption-4 text-[var(--pl-text-muted)]">{label}</div>
    <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
      <span className={`heading-5 font-mono tabular-nums ${tone}`}>{count}</span>
      {note && <span className="caption-5 text-[var(--pl-text-muted)]">{note}</span>}
    </div>
  </div>
);

const ProjectCard: React.FC<
  Pick<FleetOverviewProps, "onSelectWorkspace" | "onFocusInOrca" | "onDetachWorkspace"> & {
    project: FleetServerStatus;
    isActive: boolean;
    isQuiet: boolean;
    t: Messages;
  }
> = ({ project, isActive, isQuiet, t, onSelectWorkspace, onFocusInOrca, onDetachWorkspace }) => {
  const [detaching, setDetaching] = useState<"asked" | "busy">();
  const { workspaceId, problem, standing, totalNodes, doneCount } = project;
  const { orcaTerminalCount = 0 } = project;
  // The sentence says both already.
  const broken = standing ? 0 : countBroken(project);
  const waiting = standing ? 0 : project.attentionCount;
  const button =
    "motion-surface caption-4 rounded-lg border px-2 py-1 active:scale-[0.98] disabled:opacity-50";
  const inCard = (action: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    action();
  };
  const detach = async () => {
    setDetaching("busy");
    try {
      await onDetachWorkspace?.(workspaceId);
    } finally {
      setDetaching(undefined);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelectWorkspace(workspaceId)}
      onKeyDown={(e) => {
        const isInside = e.target !== e.currentTarget;
        if (!isInside && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onSelectWorkspace(workspaceId);
        }
      }}
      className={`motion-surface w-full cursor-pointer rounded-xl border p-4 text-left active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
        isActive
          ? "border-[var(--pl-border-selected)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-selected)]"
          : isQuiet
            ? "border-[var(--pl-border)] bg-[var(--pl-surface)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-elevated)] hover:shadow-[var(--pl-shadow-card-hover)]"
            : "border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-text-muted)] hover:shadow-[var(--pl-shadow-card-hover)]"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="title-4 truncate font-semibold text-[var(--pl-text-primary)]">
            {nameOf(project)}
          </div>
          <div className="caption-5 mt-1 truncate font-mono text-[var(--pl-text-faint)]">
            {placeOf(project)}
          </div>
        </div>
        {problem ? (
          <Chip tone={DANGER}>
            <AlertTriangleIcon className="h-3 w-3" />
            {labelOfProblem(t, problem)}
          </Chip>
        ) : (
          project.terminalWaiterCount > 0 && <Chip tone={WARN}>{t.fleetWorkerWaitingBadge}</Chip>
        )}
      </div>

      {standing && (
        <p className="mt-3">
          <StateText line={standing} />
        </p>
      )}

      {problem ? (
        <p className="caption-5 mt-3 break-words text-[var(--pl-text-secondary)]">
          {problem.code === "NO_ANSWER" ? t.fleetNoAnswerWhy : describeServerError(t, problem)}
        </p>
      ) : (
        totalNodes > 0 && (
          <div className="mt-3.5 flex items-center gap-2.5">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--pl-surface-hover)]">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{
                  width: `${Math.round((doneCount / totalNodes) * 100)}%`,
                  backgroundColor:
                    doneCount === totalNodes
                      ? "var(--pl-badge-success-dot)"
                      : "var(--pl-seg-complete)",
                }}
              />
            </div>
            <span className="caption-5 shrink-0 text-[var(--pl-text-muted)] tabular-nums">
              {doneCount}/{totalNodes} {t.fleetProgressSuffix}
            </span>
          </div>
        )
      )}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {broken > 0 && (
            <Chip tone={DANGER}>
              {t.fleetBroken} {broken}
            </Chip>
          )}
          {waiting > 0 && (
            <Chip tone={WARN}>
              {waiting} {t.fleetNeedsAttentionSuffix}
            </Chip>
          )}
          {project.scopeDriftCount > 0 && (
            <Chip tone={WARN}>
              {project.scopeDriftCount} {t.focusDriftNotice}
            </Chip>
          )}
          {orcaTerminalCount > 0 && (
            <span className="caption-5 text-[var(--pl-text-muted)] tabular-nums">
              {fill(t.orcaTerminalsOpen, { n: orcaTerminalCount })}
            </span>
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {onDetachWorkspace && detaching && (
            <>
              <button
                type="button"
                disabled={detaching === "busy"}
                onClick={inCard(() => void detach())}
                className={`${button} ${DANGER}`}
              >
                {detaching === "busy" ? t.fleetDetachingBtn : t.fleetDetachConfirmBtn}
              </button>
              <button
                type="button"
                disabled={detaching === "busy"}
                onClick={inCard(() => setDetaching(undefined))}
                className={`${button} ${NEUTRAL}`}
              >
                {t.cancel}
              </button>
            </>
          )}
          {onDetachWorkspace && !detaching && (
            <button
              type="button"
              title={t.fleetDetachTitle}
              onClick={inCard(() => setDetaching("asked"))}
              className={`${button} ${NEUTRAL}`}
            >
              {t.fleetDetachBtn}
            </button>
          )}
          {project.orcaWorktreeId && onFocusInOrca && (
            <button
              type="button"
              onClick={inCard(() => onFocusInOrca(workspaceId))}
              className={`${button} ${NEUTRAL}`}
            >
              {t.orcaFocusBtn}
            </button>
          )}
          <span className="caption-4 inline-flex shrink-0 items-center gap-1 text-[var(--pl-text-primary)]">
            {t.fleetOpenWorkspaceBtn}
            <ArrowRightIcon className="h-3 w-3" />
          </span>
        </div>
      </div>
    </div>
  );
};

export const FleetOverview: React.FC<FleetOverviewProps> = ({
  fleet,
  activeWorkspaceId,
  notifyEnabled,
  onToggleNotify,
  onSelectWorkspace,
  onOpenLaunchProject,
  onFocusInOrca,
  onDetachWorkspace,
  locale,
}) => {
  const t = MESSAGES[locale];
  const unknown = fleet.filter(({ problem }) => problem);
  const broken = fleet.reduce((sum, project) => sum + countBroken(project), 0);
  const isAllWell = fleet.every(({ standing }) => standing?.tone === "success");
  const isQuiet = ({ attentionCount, scopeDriftCount, problem }: FleetServerStatus) =>
    attentionCount === 0 && scopeDriftCount === 0 && !problem;
  const quiet = fleet.filter(isQuiet);
  const urgent = fleet
    .filter((project) => !isQuiet(project))
    .sort((a, b) => Number(countBroken(b) > 0) - Number(countBroken(a) > 0));
  const queue = useMemo(
    () =>
      fleet
        .flatMap((project) => project.attentionItems.map((item) => ({ project, item })))
        .sort(
          (a, b) =>
            getActionPriority(a.item) - getActionPriority(b.item) ||
            b.project.terminalWaiterCount - a.project.terminalWaiterCount ||
            nameOf(a.project).localeCompare(nameOf(b.project)),
        ),
    [fleet],
  );

  const drawProject = (project: FleetServerStatus) => (
    <ProjectCard
      key={`${project.workspaceId}-${project.port}`}
      project={project}
      isActive={project.workspaceId === activeWorkspaceId}
      isQuiet={isQuiet(project)}
      t={t}
      onSelectWorkspace={onSelectWorkspace}
      onFocusInOrca={onFocusInOrca}
      onDetachWorkspace={onDetachWorkspace}
    />
  );

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="grid shrink-0 grid-cols-3 gap-3">
        <Tile
          label={t.fleetProjects}
          count={fleet.length}
          note={unknown.length > 0 ? fill(t.fleetUnknown, { n: unknown.length }) : undefined}
        />
        <Tile
          label={t.homeNow}
          count={queue.length}
          tone={queue.length > 0 ? "text-[var(--pl-badge-warn-text)]" : undefined}
        />
        <Tile
          label={t.fleetBroken}
          count={broken}
          tone={broken > 0 ? "text-[var(--pl-badge-danger-text)]" : undefined}
        />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-12">
        <section className="studio-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-border)] px-4 py-3">
            <h2 className="title-4 font-semibold text-[var(--pl-text-primary)]">
              {t.viewTabFleet}
            </h2>
            <div className="flex shrink-0 items-center gap-1.5">
              {onOpenLaunchProject && (
                <button
                  type="button"
                  onClick={onOpenLaunchProject}
                  className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-1.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                  {t.launchProjectBtn}
                </button>
              )}
              <button
                type="button"
                onClick={onToggleNotify}
                title={t.fleetNotifyTitle}
                className={`motion-surface button-xsm inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1.5 whitespace-nowrap active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  notifyEnabled
                    ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                    : NEUTRAL
                }`}
              >
                <BellIcon className="h-3.5 w-3.5" />
                {notifyEnabled ? t.fleetNotifyActive : t.fleetNotifyToggle}
              </button>
            </div>
          </div>

          <div className="workbench-scroll min-h-0 flex-1 space-y-3 overflow-y-auto bg-[var(--pl-surface-inset)] p-4">
            {urgent.map(drawProject)}
            {quiet.length > 0 && (
              <>
                <div className="caption-4 px-1 pt-2 text-[var(--pl-text-muted)]">
                  {t.fleetQuietSection} ({quiet.length})
                </div>
                {quiet.map(drawProject)}
              </>
            )}
          </div>
        </section>

        <section className="studio-card flex min-h-0 flex-col overflow-hidden rounded-2xl lg:col-span-7">
          <div className="border-b border-[var(--pl-border)] px-4 py-3">
            <h2 className="title-4 py-1 font-semibold text-[var(--pl-text-primary)]">
              {t.homeNow}
            </h2>
          </div>

          <div className="workbench-scroll min-h-0 flex-1 overflow-y-auto bg-[var(--pl-surface-inset)] p-4">
            {queue.length === 0 && unknown.length > 0 && (
              <p className={`caption-4 rounded-xl border px-4 py-3 break-words ${WARN}`}>
                {fill(t.fleetQueueUnknown, { names: joinNames(t, unknown.map(nameOf)) })}
              </p>
            )}
            {fleet.length > 0 && queue.length === 0 && unknown.length === 0 && !isAllWell && (
              <p className="caption-5 px-1 text-[var(--pl-text-muted)]">{t.attentionAllClear}</p>
            )}
            {fleet.length > 0 && queue.length === 0 && isAllWell && (
              <p className="title-4 flex h-56 flex-col items-center justify-center gap-3 rounded-xl border border-[var(--pl-badge-success-border)] bg-[var(--pl-badge-success-bg)] px-6 text-center font-semibold text-[var(--pl-badge-success-text)]">
                <CheckIcon className="h-5 w-5" />
                {t.attentionAllClear}
              </p>
            )}
            <div className="space-y-2.5">
              {queue.map(({ project, item }, index) => {
                const meta = isBroken(item)
                  ? NODE_STATUS_META.drift_or_failed
                  : (HUMAN_STATE_META[item.humanState as HumanNodeState] ??
                    HUMAN_STATE_META.waiting);
                return (
                  <div
                    key={`${project.workspaceId}-${index}`}
                    className="motion-surface flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-4 shadow-[var(--pl-shadow-card)] hover:-translate-y-0.5 hover:border-[var(--pl-border-strong)] hover:shadow-[var(--pl-shadow-card-hover)]"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="caption-4 inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5"
                          style={{
                            backgroundColor: meta.badgeBg,
                            borderColor: meta.badgeBorder,
                            color: meta.badgeText,
                          }}
                        >
                          <span
                            className="inline-block h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: meta.dotColor }}
                          />
                          {labelOf(item, locale)}
                        </span>
                        <span className="caption-4 truncate rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 text-[var(--pl-text-secondary)]">
                          {nameOf(project)}
                        </span>
                      </div>
                      <div className="title-4 mt-2 font-semibold text-[var(--pl-text-primary)]">
                        {nameTogether(t, item.title, item.others ?? 0)}
                      </div>
                      {item.summary && (
                        <p className="caption-5 mt-1 line-clamp-1 text-[var(--pl-text-muted)]">
                          {item.summary}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onSelectWorkspace(project.workspaceId, item.nodeId)}
                      className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
                    >
                      {t.fleetOpenItemBtn}
                      <ArrowRightIcon className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};
