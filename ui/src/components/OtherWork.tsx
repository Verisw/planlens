import type React from "react";
import { useState } from "react";
import {
  countCrew,
  describeAgo,
  describeWork,
  fill,
  isInWork,
  nameCrew,
  nameSome,
  nameWork,
} from "../home";
import { type Locale, MESSAGES } from "../i18n";
import type { Crew, MapGap, OtherWork, ReconciledNode } from "../types";
import { Rows, Section } from "./HomeParts";
import { SMALL_BUTTON } from "./JournalPanel";

const MAX_SHOWN = 6;

interface ListProps {
  work: OtherWork[];
  nodes: ReconciledNode[];
  locale: Locale;
}

/** Beats while somebody is at it, and is only a ring once it waits to be merged. */
const Dot = ({ item, className = "" }: { item: OtherWork; className?: string }) => (
  <span
    aria-hidden="true"
    className={`h-1.5 w-1.5 shrink-0 rounded-full ${className} ${
      isInWork(item)
        ? "animate-pulse bg-[var(--pl-badge-info-dot)]"
        : "border border-[var(--pl-badge-info-dot)]"
    }`}
  />
);

/** What is in work. `isWhole`: with how far each of them got, for a list that mixes them. */
export const WorkList: React.FC<ListProps & { isWhole?: boolean }> = ({
  work,
  nodes,
  locale,
  isWhole = false,
}) => {
  const t = MESSAGES[locale];
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll ? work : work.slice(0, MAX_SHOWN);
  return (
    <div className="space-y-2">
      <Rows>
        {shown.map((item) => {
          const { title, state, steps, detail } = describeWork(item, nodes, locale);
          const line = [isWhole && state, detail].filter(Boolean).join(" · ");
          return (
            <li key={`${item.name} ${title}`} className="flex items-start gap-3 px-4 py-3">
              <Dot item={item} className="mt-[7px]" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="body-6 break-words text-[var(--pl-text-primary)]">{title}</p>
                {isWhole &&
                  steps.map((step, i) => (
                    <p
                      key={`${i} ${step}`}
                      className="caption-4 break-words text-[var(--pl-text-secondary)]"
                    >
                      {step}
                    </p>
                  ))}
                {line && (
                  <p className="caption-5 break-words text-[var(--pl-text-faint)]">{line}</p>
                )}
              </div>
              <span className="caption-5 shrink-0 text-[var(--pl-text-muted)] tabular-nums">
                {describeAgo(t, item.at, locale)}
              </span>
            </li>
          );
        })}
      </Rows>
      {shown.length < work.length && (
        <button type="button" className={SMALL_BUTTON} onClick={() => setShowsAll(true)}>
          {fill(t.homeShowRest, { n: work.length - shown.length })}
        </button>
      )}
    </div>
  );
};

/** What is over is of less interest than what goes on. */
const MAX_REST = 3;

/**
 * An agent that leads others: what the owner said to it, who is at what for it, and what came of the
 * rest. `work`: what is being done for it right now.
 */
export const CrewSection: React.FC<ListProps & { crew: Crew }> = ({
  crew,
  work,
  nodes,
  locale,
}) => {
  const t = MESSAGES[locale];
  const [showsAll, setShowsAll] = useState(false);
  const labels = {
    ...{ done: t.crewDone, failed: t.crewFailed },
    ...{ stopped: t.crewStopped, waiting: t.crewWaiting },
  };
  const rest = crew.tasks.flatMap(({ state, ...task }) =>
    state === "running" ? [] : [{ ...task, state }],
  );
  const shown = showsAll ? rest : rest.slice(0, MAX_REST);
  return (
    <Section
      title={nameCrew(crew, locale)}
      count={crew.tasks.length}
      action={
        <span className="caption-5 text-[var(--pl-text-faint)]">{countCrew(crew, locale)}</span>
      }
    >
      {crew.asked && (
        <p className="caption-4 break-words px-1 text-[var(--pl-text-secondary)]">
          {fill(t.crewAsked, { text: crew.asked })}
        </p>
      )}
      {work.length > 0 && <WorkList work={work} nodes={nodes} locale={locale} />}
      {shown.length > 0 && (
        <Rows>
          {shown.map(({ title, state, at, result }) => (
            <li key={`${at} ${title}`} className="flex items-start gap-3 px-4 py-3">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="body-6 break-words text-[var(--pl-text-secondary)]">{title}</p>
                <p className="caption-5 break-words text-[var(--pl-text-faint)]">
                  <span
                    className={
                      state === "failed" || state === "stopped"
                        ? "text-[var(--pl-badge-danger-text)]"
                        : undefined
                    }
                  >
                    {labels[state]}
                  </span>
                  {result && ` · ${result}`}
                </p>
              </div>
              <span className="caption-5 shrink-0 text-[var(--pl-text-muted)] tabular-nums">
                {describeAgo(t, at, locale)}
              </span>
            </li>
          ))}
        </Rows>
      )}
      {shown.length < rest.length && (
        <button type="button" className={SMALL_BUTTON} onClick={() => setShowsAll(true)}>
          {fill(t.homeShowRest, { n: rest.length - shown.length })}
        </button>
      )}
    </Section>
  );
};

const MAX_ROWS = 3;
const ROW_HEIGHT = 22;

/** How much higher a card on the map gets by its tasks. */
export const heightOfTasks = (count: number): number =>
  count > 0 ? 12 + Math.min(count, MAX_ROWS) * ROW_HEIGHT : 0;

/** What belongs to a part, at the foot of its card on the map. */
export const TaskRows: React.FC<{ tasks: OtherWork[]; locale: Locale }> = ({ tasks, locale }) => {
  const t = MESSAGES[locale];
  if (tasks.length === 0) return null;
  const shown = tasks.length > MAX_ROWS ? tasks.slice(0, MAX_ROWS - 1) : tasks;
  const row = "caption-5 flex items-center gap-1.5";
  return (
    <div className="border-t border-[var(--pl-border-subtle)] pt-1">
      {shown.map((item) => (
        <div
          key={`${item.name} ${nameWork(item, locale)}`}
          className={row}
          style={{ height: ROW_HEIGHT }}
        >
          <Dot item={item} />
          <span
            className="min-w-0 flex-1 truncate text-[var(--pl-text-primary)]"
            title={nameWork(item, locale)}
          >
            {nameWork(item, locale)}
          </span>
          <span className="shrink-0 text-[var(--pl-text-faint)] tabular-nums">
            {describeAgo(t, item.at, locale)}
          </span>
        </div>
      ))}
      {shown.length < tasks.length && (
        <div className={`${row} text-[var(--pl-text-faint)]`} style={{ height: ROW_HEIGHT }}>
          {fill(t.workMore, { n: tasks.length - shown.length })}
        </div>
      )}
    </div>
  );
};

/** Where the map is behind the code, one line for each reason. */
export const MapGapNote: React.FC<{ gap: MapGap; nodes: ReconciledNode[]; locale: Locale }> = ({
  gap: { files, gone, changed },
  nodes,
  locale,
}) => {
  const t = MESSAGES[locale];
  const titles = (parts: ReconciledNode[]) =>
    nameSome(
      t,
      parts.map(({ title }) => title),
    );
  const lost = nodes.filter(({ id }) => gone.includes(id));
  const open = nodes.filter(({ id, missing }) => changed.includes(id) && missing);
  const grown = nodes.filter(({ id, missing }) => changed.includes(id) && !missing);
  return (
    <div className="caption-5 min-w-0 space-y-0.5 break-words text-[var(--pl-text-secondary)]">
      {files.length > 0 && <p>{fill(t.gapFiles, { names: nameSome(t, files) })}</p>}
      {lost.length > 0 && <p>{fill(t.gapGone, { names: titles(lost) })}</p>}
      {open.length > 0 && <p>{fill(t.gapWentOn, { names: titles(open) })}</p>}
      {grown.length > 0 && <p>{fill(t.gapChanged, { names: titles(grown) })}</p>}
    </div>
  );
};

/** Above the map: what it does not show. */
export const MapNotes: React.FC<ListProps & { gap?: MapGap; offer: React.ReactNode }> = ({
  work,
  gap,
  offer,
  nodes,
  locale,
}) => {
  const t = MESSAGES[locale];
  const homeless = work.filter(({ nodeIds }) => nodeIds.length === 0);
  if (homeless.length === 0 && !gap) return null;
  return (
    <div className="space-y-2 border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-4 py-2">
      {homeless.length > 0 && (
        <p className="caption-5 break-words text-[var(--pl-text-secondary)]">
          {fill(t.workHomeless, {
            names: nameSome(
              t,
              homeless.map((item) => nameWork(item, locale)),
            ),
          })}
        </p>
      )}
      {gap && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <MapGapNote gap={gap} nodes={nodes} locale={locale} />
          {offer}
        </div>
      )}
    </div>
  );
};
