import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { changeExamples } from "../exampleChanges";
import { isService } from "../examples";
import { canMoveBase, fill } from "../home";
import { type Locale, MESSAGES } from "../i18n";
import { ask, reasonOf } from "../service";
import type { Baseline, ExampleView, GitSnapshot } from "../types";
import { FoldSection } from "./HomeParts";
import { SMALL_BUTTON, TONE } from "./JournalPanel";
import { Grid } from "./ModuleCards";

/**
 * What a repository had before anybody planned anything in it: the parts an AI has mapped, and what
 * its files tell, which is read when it is opened.
 *
 * <BaselineSection isAlone apiBase={apiBase} locale="zh" canWrite git={git} examples={examples} … />
 */
interface BaselineProps {
  apiBase: string;
  locale: Locale;
  canWrite: boolean;
  git: GitSnapshot;
  examples: ExampleView[];
  /** Moves the base of the plan forward to the latest commit. */
  onRebase: () => Promise<void>;
  onChanged: () => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

/** A project check may take this long, in seconds. */
const CHECK_LIMIT = 600;
const MAX_SHOWN = 6;

const MONO = "font-mono break-all text-[var(--pl-text-secondary)]";
const FAINT = "text-[var(--pl-text-faint)]";

const Part = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <div className="space-y-2">
    <h4 className="caption-4 text-[var(--pl-text-primary)]">{title}</h4>
    {children}
  </div>
);

/** Shows the first few, and the rest when asked. */
function ShortList<T>(props: {
  items: T[];
  more: (n: number) => string;
  children: (item: T) => React.ReactNode;
}) {
  const { items, more, children } = props;
  const [showsAll, setShowsAll] = useState(false);
  const shown = showsAll || items.length <= MAX_SHOWN + 1 ? items : items.slice(0, MAX_SHOWN);
  return (
    <ul className="caption-5 space-y-1.5">
      {shown.map(children)}
      {shown.length < items.length && (
        <li>
          <button
            type="button"
            onClick={() => setShowsAll(true)}
            className="caption-5 rounded text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {more(items.length - shown.length)}
          </button>
        </li>
      )}
    </ul>
  );
}

interface SectionProps extends BaselineProps {
  /** There is no card at all, so it is all the page has to show. */
  isAlone: boolean;
  startsOpen: boolean;
  /** Of the parts on the map; empty without one. */
  cards: React.ReactNode[];
  /** Has an AI map the project, or do so again. */
  offer: React.ReactNode;
}

export const BaselineSection: React.FC<SectionProps> = ({
  isAlone,
  startsOpen,
  cards,
  offer,
  ...props
}) => {
  const t = MESSAGES[props.locale];
  const [isBlank, setIsBlank] = useState(false);
  // A project that has just begun is told what will be here instead.
  if (isAlone && isBlank) return null;
  return (
    <FoldSection
      isSub={!isAlone}
      startsOpen={startsOpen}
      title={t.baseTitle}
      count={cards.length > 0 ? cards.length : undefined}
      note={<span className="caption-5 font-normal text-[var(--pl-text-faint)]">{t.baseNote}</span>}
    >
      {cards.length === 0 ? (
        <div className="space-y-4">
          {offer}
          <BaselineView {...props} onBlank={() => setIsBlank(true)} />
        </div>
      ) : (
        <div className="space-y-4">
          <Grid>{cards}</Grid>
          {offer}
          <FoldSection isSub title={t.baseFacts}>
            <BaselineView {...props} onBlank={() => undefined} />
          </FoldSection>
        </div>
      )}
    </FoldSection>
  );
};

const BaselineView: React.FC<BaselineProps & { onBlank: () => void }> = (props) => {
  const { apiBase, locale, canWrite, git, examples, onRebase, onChanged, onToast } = props;
  const t = MESSAGES[locale];
  const [found, setFound] = useState<Baseline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const blank = useRef(props.onBlank);
  blank.current = props.onBlank;

  const load = useCallback(async () => {
    setError(null);
    try {
      const { hotFiles, ...rest } = await ask<Baseline>({ apiBase, locale }, "/api/baseline");
      // A file that was changed once does not change often.
      const next = { ...rest, hotFiles: hotFiles.filter(({ commits }) => commits > 1) };
      setFound(next);
      const { packages, commands, ruleFiles, newFolders = [], plan } = next;
      const lists = [packages, commands, ruleFiles, newFolders, next.hotFiles];
      if (!plan && lists.every(({ length }) => length === 0)) blank.current();
    } catch (err: unknown) {
      setError(reasonOf(err));
    }
  }, [apiBase, locale]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error) {
    return (
      <div
        className={`caption-4 flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${TONE.warn}`}
      >
        <span role="alert">{fill(t.baseLoadFailed, { why: error })}</span>
        <button type="button" className={SMALL_BUTTON} onClick={() => void load()}>
          {t.retry}
        </button>
      </div>
    );
  }
  if (!found) return <div className="skeleton-block h-32 rounded-2xl" aria-hidden="true" />;

  const {
    packages,
    hotFiles,
    commands,
    ruleFiles,
    fileCount,
    uncovered,
    newFolders = [],
    plan,
  } = found;
  const more = (n: number) => fill(t.homeShowRest, { n });
  const changed = git.files.filter(({ path }) => !path.startsWith(".planlens/")).length;

  const isProjectCheck = (command: string) =>
    examples.some(
      ({ check, paths }) => !isService(check) && check.run === command && !paths.length,
    );
  const makeCheck = async (command: string) => {
    setIsBusy(true);
    const { refusal } = await changeExamples(
      { apiBase, locale },
      {
        action: "set",
        title: fill(t.baseCheckTitle, { command }),
        run: command,
        timeoutSec: CHECK_LIMIT,
        expect: {},
        paths: [],
      },
    );
    setIsBusy(false);
    if (refusal) onToast("error", refusal.text);
    else {
      onToast("success", t.baseCheckSet);
      onChanged();
    }
  };

  return (
    <div className="studio-card space-y-5 rounded-2xl p-4 sm:p-5">
      {changed > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="caption-5 text-[var(--pl-text-secondary)]">
            {fill(t.baseChanged, { n: changed })}
          </p>
          {canWrite && canMoveBase(git) && (
            <button
              type="button"
              className={SMALL_BUTTON}
              disabled={isBusy}
              onClick={async () => {
                setIsBusy(true);
                await onRebase();
                await load();
                setIsBusy(false);
              }}
            >
              {t.baseSeenBtn}
            </button>
          )}
        </div>
      )}

      {plan && (
        <Part title={t.basePlan}>
          <p className="caption-5 break-words text-[var(--pl-text-secondary)]">
            {fill(t.basePlanNote, { path: plan.path, n: plan.tasks })}
          </p>
          <code className="caption-5 block break-all text-[var(--pl-text-primary)] select-all">
            {plan.command}
            {locale === "en" && " --lang en"}
          </code>
        </Part>
      )}

      {commands.length > 0 && (
        <Part title={t.baseCommands}>
          <ul className="caption-5 space-y-2.5">
            {commands.map(({ command, runs, from, changesFiles }) => (
              <li
                key={`${from} ${command}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5"
              >
                <span className="min-w-0 flex-1 basis-56">
                  <code className="break-all text-[var(--pl-text-primary)]">{command}</code>
                  {runs !== command && <code className={`${FAINT} ml-3 break-all`}>{runs}</code>}
                </span>
                {changesFiles ? (
                  <span className={FAINT}>{t.baseChangesFiles}</span>
                ) : isProjectCheck(command) ? (
                  <span className={FAINT}>{t.baseIsCheck}</span>
                ) : (
                  canWrite && (
                    <button
                      type="button"
                      className={SMALL_BUTTON}
                      disabled={isBusy}
                      onClick={() => void makeCheck(command)}
                    >
                      {t.baseMakeCheck}
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        </Part>
      )}

      {(packages.length > 0 || hotFiles.length > 0) && (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          {packages.length > 0 && (
            <Part title={fill(t.basePackages, { n: packages.length })}>
              <ShortList items={packages} more={more}>
                {({ path, name }) => (
                  <li key={path} className="flex flex-wrap gap-x-3">
                    <span className="text-[var(--pl-text-secondary)]">{name}</span>
                    {name !== path && <span className={`${FAINT} font-mono`}>{path}</span>}
                  </li>
                )}
              </ShortList>
            </Part>
          )}
          {hotFiles.length > 0 && (
            <Part title={t.baseHotFiles}>
              <ShortList items={hotFiles} more={more}>
                {({ path, commits }) => (
                  <li key={path} className="flex justify-between gap-3">
                    <span className={MONO}>{path}</span>
                    <span className={`${FAINT} shrink-0 tabular-nums`}>
                      {fill(t.baseTimes, { n: commits })}
                    </span>
                  </li>
                )}
              </ShortList>
            </Part>
          )}
        </div>
      )}

      {ruleFiles.length > 0 && (
        <Part title={t.baseRuleFiles}>
          <p className="caption-5">
            <span className={MONO}>{ruleFiles.join(", ")}</span>
          </p>
        </Part>
      )}

      <div className={`caption-5 space-y-1 ${FAINT}`}>
        {newFolders.length > 0 && (
          <p>
            {t.baseNewFolders}
            <span className="font-mono">{newFolders.map((folder) => `${folder}/`).join(", ")}</span>
          </p>
        )}
        {uncovered !== undefined && (
          <p>{fill(t.baseUncovered, { all: fileCount, n: uncovered })}</p>
        )}
      </div>
    </div>
  );
};
