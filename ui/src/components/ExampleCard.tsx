import type React from "react";
import { useState } from "react";
import { useKeptDraft } from "../drafts";
import { changeExamples, isOutdated, type Refusal } from "../exampleChanges";
import { isDraftDirty, openDraft } from "../exampleForm";
import { describeAdvice, describeWhyNot, isService, type OwnChange } from "../examples";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import { type ExampleView, formatTimestamp } from "../types";
import { ExampleEditor } from "./ExampleEditor";
import {
  actualText,
  ExampleState,
  Expected,
  HowItRuns,
  Outcome,
  Printed,
  RefusalNote,
  TwoWordings,
} from "./ExampleParts";
import { ChevronDownIcon } from "./Icons";
import { MAIN_BUTTON, SMALL_BUTTON, TONE } from "./JournalPanel";
import { ConfirmButton } from "./RuleParts";

export interface ExampleCardProps {
  example: ExampleView;
  apiBase: string;
  locale: Locale;
  canWrite: boolean;
  /** `own` when only a setting of the owner changed, not what the example says. */
  onChanged: (own?: OwnChange) => void;
  onToast: (kind: "success" | "error", text: string) => void;
}

const MUTED = "caption-5 break-words text-[var(--pl-text-muted)]";

const Badge = ({ text, tone }: { text: string; tone: keyof typeof TONE }) => (
  <span className={`caption-5 rounded-full border px-2 py-0.5 ${TONE[tone]}`}>{text}</span>
);

/** What is only worth knowing now and then. */
function Details(props: {
  example: ExampleView;
  isOutputShown: boolean;
  t: Messages;
  locale: Locale;
}) {
  const { example, isOutputShown, t, locale } = props;
  const { check, result, paths, rules } = example;
  const headers = isService(check) ? Object.entries(check.request.headers ?? {}) : [];
  const input = isService(check) ? check.request.body : check.input;
  return (
    <>
      {check.prepare && <Printed label={t.exPrepare} text={check.prepare} />}
      {headers.length > 0 && (
        <Printed
          label={t.exHeaders}
          text={headers.map(([name, value]) => `${name}: ${value}`).join("\n")}
        />
      )}
      {input !== undefined && (
        <Printed
          label={isService(check) ? t.exBody : t.exInput}
          text={typeof input === "string" ? input : JSON.stringify(input, null, 2)}
        />
      )}
      {result && !isOutputShown && (
        <Printed label={t.exLastSeen} text={actualText(result.output, check, t)} />
      )}
      {result?.errors && !isOutputShown && <Printed label={t.exErrors} text={result.errors} />}
      <p className={MUTED}>
        {t.rulesPathsLabel}
        {paths.length > 0 ? paths.join(", ") : t.rulesWholeProject}
      </p>
      {rules.length > 0 && (
        <p className={MUTED}>
          {t.exRulesLabel}
          {rules.map(({ label }) => label).join(", ")}
        </p>
      )}
      {result && (
        <p className={MUTED}>{t.exLastRun.replace("{time}", formatTimestamp(result.at, locale))}</p>
      )}
    </>
  );
}

/** One example: how it stands, how it runs, what should come out, and what the owner can do. */
export const ExampleCard: React.FC<ExampleCardProps> = (props) => {
  const { apiBase, locale, canWrite, onChanged, onToast } = props;
  const t = MESSAGES[locale];
  const [isBusy, setIsBusy] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>();
  const [isOpen, setIsOpen] = useState(false);
  /** The version that a change was made to, and what came of it. */
  const [changed, setChanged] = useState<{ from: string; to: ExampleView } | undefined>();
  // Until the page has read it too, or the next click would be about what is no longer there.
  const example = changed?.from === props.example.base ? changed.to : props.example;
  const { exampleId: id, base, title, check, state, result, blocked, proposal, caught } = example;
  const { isConfirmed, counts, runsByItself, whyNot } = example;
  const [draft, setDraft] = useKeptDraft(`${apiBase}:${id}`, isDraftDirty);

  /** Reads everything again when it worked, or when the page was behind. */
  const settle = (refused: Refusal | undefined, own?: OwnChange) => {
    setRefusal(refused);
    if (!refused || isOutdated(refused)) onChanged(own);
  };

  const change = async (body: Parameters<typeof changeExamples>[1]) => {
    setIsBusy(true);
    const { refusal: refused, examples } = await changeExamples({ apiBase, locale }, body);
    setIsBusy(false);
    const now = examples?.find(({ exampleId }) => exampleId === id);
    if (now && now.base !== base) setChanged({ from: props.example.base, to: now });
    const isSetting = now && body.action === "manual-only";
    settle(refused, isSetting ? { id, from: base, to: now.base } : undefined);
    if (!refused) onToast("success", t.rulesDoneToast);
  };

  const run = async () => {
    setIsRunning(true);
    const { refusal: refused } = await changeExamples(
      { apiBase, locale },
      { action: "run", ids: [id] },
    );
    setIsRunning(false);
    settle(refused);
  };

  const button = (label: string, onClick: () => void, className = SMALL_BUTTON) => (
    <button type="button" className={className} disabled={isBusy} onClick={onClick}>
      {label}
    </button>
  );
  const isManual = whyNot === "manual";
  const manualBox = (
    <label className="caption-5 flex w-fit cursor-pointer items-center gap-1.5 text-[var(--pl-text-secondary)]">
      <input
        type="checkbox"
        checked={isManual}
        disabled={isBusy}
        onChange={(e) => void change({ action: "manual-only", id, base, value: e.target.checked })}
        className="h-3.5 w-3.5 accent-[var(--pl-accent)]"
      />
      {t.exManualOnly}
    </label>
  );

  const advice = describeAdvice(t, example);
  const explanation =
    state === "failed" || state === "cannot-run" ? result?.explanation : undefined;
  const isBlocked = blocked && (!result || blocked.at > result.at);
  const why = describeWhyNot(t, example);
  // Something about the example itself keeps it from running unattended, whatever the owner says.
  const isHeldBack = whyNot === "touches" || whyNot === "writes" || whyNot === "not-repeatable";
  const showsActual = !isConfirmed || state === "failed";
  // One from another branch would only turn red here. Running it shows whether it fits.
  const canDecide = canWrite && counts;
  const asksToConfirm = canDecide && !isConfirmed && !isHeldBack;
  // It can only be written again: what it says is not all there.
  const isHidden = whyNot === "holds-secret";

  return (
    <div className="space-y-2.5 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-3.5">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h4 className="title-4 min-w-0 break-words text-[var(--pl-text-primary)]">
            {title}
            <span className="caption-5 ml-2 font-mono text-[var(--pl-text-faint)]">
              {example.label}
            </span>
          </h4>
          <ExampleState example={example} t={t} />
        </div>
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          {!isConfirmed && counts && <Badge text={t.exWaitingBadge} tone="info" />}
          {!example.showsResult && <Badge text={t.exSelfTestBadge} tone="neutral" />}
          {caught && <Badge text={t.exCaughtBadge} tone="neutral" />}
        </div>
      </div>

      {explanation && (
        <p className="caption-2 break-words text-[var(--pl-text-primary)]">{explanation}</p>
      )}
      {advice && <p className={MUTED}>{advice}</p>}
      {isBlocked && (
        <p className={MUTED}>{t.exBlocked.replace("{why}", () => blocked.explanation)}</p>
      )}
      {refusal && <RefusalNote refusal={refusal} />}

      {draft ? (
        <ExampleEditor
          draft={draft}
          onChange={setDraft}
          onCancel={() => setDraft(null)}
          onSave={async (request) => {
            const { refusal: refused } = await changeExamples(
              { apiBase, locale },
              { action: "set", id, base: draft.base ?? base, ...request },
            );
            if (!refused) {
              setDraft(null);
              onToast("success", t.rulesDoneToast);
              onChanged();
            } else if (isOutdated(refused)) {
              // The owner has now been told to look, so the next save builds on what is there.
              setDraft({ ...draft, base: undefined });
              onChanged();
            }
            return refused;
          }}
          t={t}
        >
          {!draft.base && (
            <div className="space-y-2">
              <p className={MUTED}>{t.rulesNowReads}</p>
              <HowItRuns check={check} t={t} />
              <Expected check={check} t={t} />
            </div>
          )}
        </ExampleEditor>
      ) : (
        <>
          {proposal ? (
            <>
              <TwoWordings current={example} proposal={proposal} t={t} />
              {canDecide && (
                <div className="flex flex-wrap items-center gap-1.5">
                  {button(
                    t.exUseNewBtn,
                    () => void change({ action: "confirm", items: [{ id, base }] }),
                    MAIN_BUTTON,
                  )}
                  {button(
                    t.exKeepOldBtn,
                    () => void change({ action: "drop", id, base, what: "proposal" }),
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <HowItRuns check={check} t={t} />
              <Outcome version={example} showsActual={showsActual} t={t} />
              {showsActual && result?.errors && <Printed label={t.exErrors} text={result.errors} />}
              {example.buildFolder && (
                <p className={MUTED}>
                  {t.exOldBuild.replace("{folder}", () => example.buildFolder ?? "")}
                </p>
              )}
            </>
          )}

          {asksToConfirm ? (
            <div className="space-y-1.5">
              <p className={MUTED}>
                {why} {!isManual && (example.runsByItself ? t.exOnGuardNote : t.exConfirmNote)}
              </p>
              {manualBox}
            </div>
          ) : (
            why && <p className={MUTED}>{why}</p>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {canDecide &&
              !isConfirmed &&
              !isHidden &&
              button(
                t.exConfirmBtn,
                () => void change({ action: "confirm", items: [{ id, base }] }),
                MAIN_BUTTON,
              )}
            {canWrite && !isHidden && (
              <button
                type="button"
                className={SMALL_BUTTON}
                disabled={isBusy || isRunning}
                onClick={() => void run()}
              >
                {isRunning ? t.exRunning : t.exRunBtn}
              </button>
            )}
            {canDecide && button(t.exEditBtn, () => setDraft(openDraft(example)))}
            {canWrite && (
              <ConfirmButton
                label={t.exDropBtn}
                confirm={t.exDropConfirm}
                onConfirm={() =>
                  void change({
                    action: "drop",
                    id,
                    base,
                    what: isConfirmed ? "example" : "proposal",
                  })
                }
              />
            )}
            <button
              type="button"
              aria-expanded={isOpen}
              onClick={() => setIsOpen(!isOpen)}
              className="motion-surface caption-5 ml-auto inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              {t.exMore}
              <ChevronDownIcon className={`h-3 w-3 ${isOpen ? "rotate-180" : ""}`} />
            </button>
          </div>
          {isOpen && (
            <div className="space-y-2 border-t border-[var(--pl-border-subtle)] pt-2.5">
              <Details
                example={example}
                isOutputShown={!proposal && (showsActual || caught !== undefined)}
                t={t}
                locale={locale}
              />
              {canDecide && isConfirmed && (runsByItself || isManual) && manualBox}
            </div>
          )}
        </>
      )}
    </div>
  );
};
