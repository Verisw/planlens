import type { Messages } from "../i18n";
import type { StatusLine } from "../statusLines";

const TEXT = {
  success: "text-[var(--pl-badge-success-text)]",
  warn: "text-[var(--pl-badge-warn-text)]",
  danger: "text-[var(--pl-badge-danger-text)]",
  neutral: "text-[var(--pl-text-secondary)]",
} as const;
const DOT = {
  success: "bg-[var(--pl-badge-success-dot)]",
  warn: "bg-[var(--pl-badge-warn-dot)]",
  danger: "bg-[var(--pl-badge-danger-dot)]",
  neutral: "bg-[var(--pl-badge-neutral-dot)]",
} as const;

export function StateText({ line }: { line: StatusLine }) {
  return (
    <span className={`caption-4 inline-flex items-center gap-1.5 ${TEXT[line.tone]}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${DOT[line.tone]}`} />
      {line.text}
    </span>
  );
}

/** What the owner does to see for themselves what no command can tell. */
export const LookSteps = ({ steps, t }: { steps: string[]; t: Messages }) => (
  <div className="caption-5 flex gap-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2">
    <span className="shrink-0 text-[var(--pl-text-faint)]">{t.lookTitle}</span>
    <ol className="min-w-0 list-decimal space-y-0.5 pl-4 text-[var(--pl-text-secondary)]">
      {steps.map((step) => (
        <li key={step} className="break-words">
          {step}
        </li>
      ))}
    </ol>
  </div>
);

/** How the whole project stands. */
export const StandingDot = ({ tone }: Pick<StatusLine, "tone">) => (
  <span aria-hidden="true" className={`mt-2.5 h-3 w-3 shrink-0 rounded-full ${DOT[tone]}`} />
);

/**
 * What the checks say, and below it what the owner did.
 *
 * <StatusLines {...describeNode(t, node, locale)} />
 * <StatusLines checks={describeChecks(t, area.checks)} />
 */
export function StatusLines({ checks, owner }: { checks: StatusLine; owner?: StatusLine | null }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className={`caption-1 flex items-center gap-2 ${TEXT[checks.tone]}`}>
        <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${DOT[checks.tone]}`} />
        {checks.text}
      </span>
      {owner && (
        <span className="caption-5 pl-4">
          <span
            className={owner.tone === "neutral" ? "text-[var(--pl-text-muted)]" : TEXT[owner.tone]}
          >
            {owner.text}
          </span>
          {owner.note && <span className="ml-2 text-[var(--pl-text-faint)]">{owner.note}</span>}
        </span>
      )}
    </div>
  );
}
