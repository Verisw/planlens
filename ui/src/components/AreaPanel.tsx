import type React from "react";
import { fill } from "../home";
import { type Locale, MESSAGES } from "../i18n";
import type { RuleDesk } from "../ruleTable";
import { describeChecks } from "../statusLines";
import type { Attached, ChangedFileInfo, CheckLine, ExampleView, RuleViolation } from "../types";
import { ExamplesSection } from "./ExamplesSection";
import { ChangedFiles } from "./NodeInspector";
import { DeadEndList, RuleList } from "./RuleParts";
import { StatusLines } from "./StatusLines";

const HEADING = "title-4 font-semibold text-[var(--pl-text-primary)]";

export interface AttachedNotesProps {
  attached: Attached;
  desk: RuleDesk;
  examples: ExampleView[];
  violations: RuleViolation[];
  canWrite: boolean;
  locale: Locale;
}

/** The rules and dead ends that hang on one card. Nothing at all when there are none. */
export function AttachedNotes(props: AttachedNotesProps) {
  const { attached, desk, examples, violations, canWrite, locale } = props;
  const t = MESSAGES[locale];
  const rules = (desk.table?.rules ?? []).filter(({ ruleId }) => attached.rules.includes(ruleId));
  const deadEnds = (desk.table?.deadEnds ?? []).filter(({ id }) => attached.deadEnds.includes(id));
  return (
    <>
      {rules.length > 0 && (
        <section className="space-y-3">
          <h3 className={HEADING}>{t.homeRulesHere}</h3>
          <RuleList
            rules={rules}
            desk={desk}
            canWrite={canWrite}
            examples={examples}
            violations={violations}
            t={t}
          />
        </section>
      )}
      {deadEnds.length > 0 && (
        <section className="space-y-3">
          <h3 className={HEADING}>{t.rulesDeadEndsTitle}</h3>
          <DeadEndList items={deadEnds} desk={desk} canWrite={canWrite} t={t} />
        </section>
      )}
    </>
  );
}

/** A part of the project that no milestone covers, or all of it. */
export const AreaPanel: React.FC<
  AttachedNotesProps & {
    /** Of its card. */
    id: string;
    name: string;
    /** Empty for the whole project. */
    paths: string[];
    checks: CheckLine;
    changedFiles: ChangedFileInfo[];
    apiBase: string;
    onChanged: () => void;
    onToast: (kind: "success" | "error", text: string) => void;
  }
> = (props) => {
  const { id, name, paths, checks, changedFiles, apiBase, locale, canWrite, attached } = props;
  const t = MESSAGES[locale];
  const own = props.examples.filter(({ exampleId }) => attached.examples.includes(exampleId));
  return (
    <div className="workbench-scroll h-full space-y-5 overflow-y-auto pr-1 pb-4">
      <section className="studio-card space-y-3 rounded-2xl p-5">
        <h2 className="heading-6 break-words text-[var(--pl-text-primary)]">{name}</h2>
        <StatusLines checks={describeChecks(t, checks)} />
        <p className="caption-5 break-words text-[var(--pl-text-muted)]">
          {t.rulesPathsLabel}
          {paths.length > 0 ? (
            <span className="font-mono">{paths.join(", ")}</span>
          ) : (
            t.rulesWholeProject
          )}
        </p>
      </section>
      <section className="studio-card rounded-2xl p-4">
        <ExamplesSection
          card={{ id, name }}
          examples={own}
          apiBase={apiBase}
          locale={locale}
          canWrite={canWrite}
          paths={paths}
          onChanged={props.onChanged}
          onToast={props.onToast}
          empty={<p className="caption-5 text-[var(--pl-text-muted)]">{t.exNoneYet}</p>}
        />
      </section>
      <AttachedNotes {...props} />
      {changedFiles.length > 0 && (
        <section className="space-y-3">
          <h3 className={HEADING}>{fill(t.areaChanged, { n: changedFiles.length })}</h3>
          <ChangedFiles files={changedFiles} apiBase={apiBase} locale={locale} />
        </section>
      )}
    </div>
  );
};
