import type React from "react";
import { useId, useState } from "react";
import { ChevronRightIcon } from "./Icons";

const HEADING = "title-3 font-semibold text-[var(--pl-text-primary)]";
const FOCUS =
  "focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pl-ring-focus)]";

const Count = ({ n }: { n: number }) => (
  <span className="ml-2 font-normal text-[var(--pl-text-faint)] tabular-nums">{n}</span>
);

const Chevron = ({ isOpen }: { isOpen: boolean }) => (
  <ChevronRightIcon
    className={`motion-surface h-3.5 w-3.5 shrink-0 text-[var(--pl-text-faint)] ${isOpen ? "rotate-90" : ""}`}
  />
);

/** Rows that belong together, with thin lines between them. */
export const Rows = ({ children }: { children: React.ReactNode }) => (
  <ul className="studio-card divide-y divide-[var(--pl-border-subtle)] overflow-hidden rounded-2xl">
    {children}
  </ul>
);

/** One part of the home page. */
export function Section(props: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const id = useId();
  const { title, count, action, children } = props;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex min-h-7 flex-wrap items-center justify-between gap-2 px-1">
        <h2 id={id} className={HEADING}>
          {title}
          {count !== undefined && <Count n={count} />}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * A part that is folded away. What is in it only exists while it is open. `holdsDraft` opens it,
 * because the owner is writing something in there.
 */
export function FoldSection(props: {
  title: React.ReactNode;
  count?: number;
  note?: React.ReactNode;
  /** Smaller, for a part of a part. */
  isSub?: boolean;
  startsOpen?: boolean;
  holdsDraft?: boolean;
  children: React.ReactNode;
}) {
  const { title, count, note, isSub, startsOpen = false, holdsDraft = false, children } = props;
  const [isOpen, setIsOpen] = useState(startsOpen || holdsDraft);
  const shown = isOpen || holdsDraft;
  const Heading = isSub ? "h3" : "h2";
  return (
    <section className="space-y-3">
      <Heading className={isSub ? "title-4 text-[var(--pl-text-secondary)]" : HEADING}>
        <button
          type="button"
          aria-expanded={shown}
          onClick={() => setIsOpen(!shown)}
          className={`motion-surface flex w-full flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-1 py-1 text-left hover:text-[var(--pl-text-primary)] ${FOCUS}`}
        >
          <Chevron isOpen={shown} />
          <span>
            {title}
            {count !== undefined && <Count n={count} />}
          </span>
          {note}
        </button>
      </Heading>
      {shown && children}
    </section>
  );
}

/** One line that opens. `meta` is said quietly at its end, below it on narrow screens. */
export function FoldRow(props: {
  title: string;
  meta?: React.ReactNode;
  holdsDraft?: boolean;
  children: React.ReactNode;
}) {
  const { title, meta, holdsDraft = false, children } = props;
  const [isOpen, setIsOpen] = useState(holdsDraft);
  const shown = isOpen || holdsDraft;
  return (
    <li>
      <button
        type="button"
        aria-expanded={shown}
        onClick={() => setIsOpen(!shown)}
        className={`motion-surface flex w-full items-start gap-2.5 px-4 py-3 text-left hover:bg-[var(--pl-surface-hover)] ${FOCUS}`}
      >
        <span className="mt-[3px]">
          <Chevron isOpen={shown} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
          <span
            className={`body-6 min-w-0 flex-1 text-[var(--pl-text-primary)] ${
              shown ? "break-words whitespace-pre-line" : "line-clamp-2 sm:line-clamp-1"
            }`}
          >
            {title}
          </span>
          {meta && (
            <span className="caption-5 flex shrink-0 flex-wrap gap-x-3 text-[var(--pl-text-faint)] sm:max-w-[45%] sm:justify-end">
              {meta}
            </span>
          )}
        </span>
      </button>
      {shown && <div className="space-y-3 pr-4 pb-4 pl-10">{children}</div>}
    </li>
  );
}
