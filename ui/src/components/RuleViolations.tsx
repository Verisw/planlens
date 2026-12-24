import type { Messages } from "../i18n";
import type { RuleViolation } from "../types";

export function RuleViolations({ items, t }: { items: RuleViolation[]; t: Messages }) {
  return (
    <div className="caption-5 mt-3 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3 py-2 text-[var(--pl-badge-warn-text)]">
      <span>
        {t.ruleViolationsNotice} ({items.length})
      </span>
      <ul className="mt-1 list-disc break-words pl-4">
        {items.map((item) => (
          <li key={`${item.ruleId} ${item.forbidden} ${item.path}:${item.line}`}>
            {item.title} ·{" "}
            <span className="font-mono">
              {item.unchecked ? item.path : `${item.path}:${item.line}`}
            </span>{" "}
            · {item.unchecked ? t.ruleUncheckedLabel : item.snippet}
          </li>
        ))}
      </ul>
    </div>
  );
}
