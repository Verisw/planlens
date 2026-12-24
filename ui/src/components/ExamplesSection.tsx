import type React from "react";
import { useState } from "react";
import { useKeptDraft } from "../drafts";
import { changeExamples, isOutdated, type Refusal } from "../exampleChanges";
import { type CardRef, isDraftDirty, openDraft } from "../exampleForm";
import { listFixed, type OwnChange, orderExamples } from "../examples";
import { type Locale, MESSAGES } from "../i18n";
import type { ExampleView } from "../types";
import { ExampleCard } from "./ExampleCard";
import { ExampleEditor } from "./ExampleEditor";
import { RefusalNote } from "./ExampleParts";
import { SMALL_BUTTON } from "./JournalPanel";

/**
 * Examples of a milestone, a part of the project, or all of them. Give it a `key` that changes with
 * what it is about.
 *
 * <ExamplesSection card={{ id: `node:${node.id}`, name: node.title }} examples={own} canWrite
 *   apiBase={apiBase} locale="zh" onChanged={reload} onToast={showToast} empty={<p>…</p>} />
 */
export interface ExamplesSectionProps {
  /** Where they hang. What is typed for a new one stays with it, whatever files it lists. */
  card: CardRef;
  examples: ExampleView[];
  apiBase: string;
  locale: Locale;
  canWrite: boolean;
  /** Something was changed or is out of date, so the page has to load again. */
  onChanged: (own?: OwnChange) => void;
  onToast: (kind: "success" | "error", text: string) => void;
  /** Shown when there is none. */
  empty: React.ReactNode;
  /** Files a new example is about, unless the owner says otherwise. */
  paths?: string[];
  /** The milestone a new example is made for. */
  nodeId?: string;
}

export const ExamplesSection: React.FC<ExamplesSectionProps> = ({
  card,
  examples,
  apiBase,
  locale,
  canWrite,
  onChanged,
  onToast,
  empty,
  paths = [],
  nodeId,
}) => {
  const t = MESSAGES[locale];
  const [draft, setDraft] = useKeptDraft(`${apiBase}:new:${card.id}`, isDraftDirty);
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>();
  const fixed = canWrite ? listFixed(examples) : [];

  const confirmAll = async () => {
    setIsBusy(true);
    const items = fixed.map(({ exampleId, base }) => ({ id: exampleId, base }));
    const { refusal: refused } = await changeExamples(
      { apiBase, locale },
      { action: "confirm", items },
    );
    setIsBusy(false);
    setRefusal(refused);
    if (!refused) onToast("success", t.rulesDoneToast);
    if (!refused || isOutdated(refused)) onChanged();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="title-4 font-semibold text-[var(--pl-text-primary)]">
          {t.exTitle}
          {examples.length > 0 && (
            <span className="ml-1.5 font-normal text-[var(--pl-text-faint)] tabular-nums">
              {examples.length}
            </span>
          )}
        </h3>
        {canWrite && !draft && (
          <button
            type="button"
            className={SMALL_BUTTON}
            onClick={() => setDraft(openDraft(undefined, paths, card))}
          >
            {t.exAddBtn}
          </button>
        )}
      </div>

      {refusal && <RefusalNote refusal={refusal} />}
      {fixed.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="caption-5 text-[var(--pl-text-muted)]">{t.exConfirmAllNote}</p>
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={isBusy}
            onClick={() => void confirmAll()}
          >
            {t.exConfirmAllBtn.replace("{n}", String(fixed.length))}
          </button>
        </div>
      )}

      {draft && (
        <div className="space-y-2.5 rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface)] p-3.5">
          <h4 className="title-4 text-[var(--pl-text-primary)]">{t.exNewTitle}</h4>
          <ExampleEditor
            draft={draft}
            onChange={setDraft}
            onCancel={() => setDraft(null)}
            onSave={async (request) => {
              const { refusal: refused } = await changeExamples(
                { apiBase, locale },
                { action: "set", ...request, ...(nodeId ? { nodeId } : {}) },
              );
              if (!refused) {
                setDraft(null);
                onToast("success", t.rulesDoneToast);
                onChanged();
              }
              return refused;
            }}
            t={t}
          />
        </div>
      )}

      {examples.length === 0 && !draft && empty}
      {examples.length > 0 && (
        <ul className="space-y-3">
          {orderExamples(examples).map((example) => (
            <li key={example.exampleId}>
              <ExampleCard
                example={example}
                apiBase={apiBase}
                locale={locale}
                canWrite={canWrite}
                onChanged={onChanged}
                onToast={onToast}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};
