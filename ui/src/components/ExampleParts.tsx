import type { Refusal } from "../exampleChanges";
import { describeCheck, describeExample } from "../examples";
import type { Messages } from "../i18n";
import type { ExampleCheck, ExampleVersionView, ExampleView } from "../types";
import { TONE } from "./JournalPanel";
import { StateText } from "./StatusLines";

const LABEL = "caption-5 text-[var(--pl-text-faint)]";
const SIDE_BY_SIDE = "grid grid-cols-1 gap-2 sm:grid-cols-2";

/** Text as it is printed, with its line breaks. */
export function Printed({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0">
      <div className={LABEL}>{label}</div>
      <pre className="workbench-scroll mt-1 max-h-48 overflow-auto rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-2.5 py-1.5 font-mono text-xs whitespace-pre-wrap break-words text-[var(--pl-text-primary)]">
        {text}
      </pre>
    </div>
  );
}

/** How an example stands. One from another branch says where it is from, and quietly. */
export function ExampleState({
  example,
  t,
}: {
  example: ExampleVersionView & Partial<Pick<ExampleView, "counts" | "madeIn">>;
  t: Messages;
}) {
  const line = describeExample(t, example);
  if (example.counts !== false) return <StateText line={line} />;
  return <span className="caption-5 text-[var(--pl-text-faint)]">{line.text}</span>;
}

export function HowItRuns({ check, t }: { check: ExampleCheck; t: Messages }) {
  const { run, start } = describeCheck(t, check);
  return (
    <div className="min-w-0 font-mono text-xs break-words whitespace-pre-wrap">
      <div className="text-[var(--pl-text-primary)]">{run}</div>
      {start && (
        <div className="mt-0.5 text-[var(--pl-text-faint)]">
          {t.exStartsWith}
          {start}
        </div>
      )}
    </div>
  );
}

function Chips({ label, texts }: { label: string; texts: string[] }) {
  return texts.map((text) => (
    <span
      key={text}
      className="caption-5 max-w-full rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-1.5 py-0.5 break-words text-[var(--pl-text-primary)]"
    >
      <span className="mr-1.5 text-[var(--pl-text-faint)]">{label}</span>
      <span className="font-mono whitespace-pre-wrap">{text}</span>
    </span>
  ));
}

/** What should come out. */
export function Expected({ check, t }: { check: ExampleCheck; t: Messages }) {
  const { output, remark, has, hasNot, errorHas, code } = describeCheck(t, check);
  return (
    <div className="min-w-0 space-y-1.5">
      {output ? (
        <Printed label={t.exExpected} text={output} />
      ) : (
        <div className={LABEL}>{t.exExpected}</div>
      )}
      {remark && <p className="caption-5 text-[var(--pl-text-secondary)]">{remark}</p>}
      {(code || has.length + hasNot.length + errorHas.length > 0) && (
        <div className="flex flex-wrap gap-1.5">
          {code && (
            <span className="caption-5 rounded-md border border-[var(--pl-border)] px-1.5 py-0.5 text-[var(--pl-text-secondary)]">
              {code}
            </span>
          )}
          <Chips label={t.exHas} texts={has} />
          <Chips label={t.exHasNot} texts={hasNot} />
          <Chips label={t.exErrorHas} texts={errorHas} />
        </div>
      )}
    </div>
  );
}

/** An answer is easier to compare with the JSON it should be when both are laid out the same. */
function layOut(output: string, { expect }: ExampleCheck): string {
  if (expect.json === undefined) return output;
  try {
    return JSON.stringify(JSON.parse(output), null, 2);
  } catch {
    return output;
  }
}

export const actualText = (output: string, check: ExampleCheck, t: Messages): string =>
  layOut(output, check).trimEnd() || t.exNoOutput;

/** Its output is the expected text then, and showing it as well would only say the same twice. */
const isAsExpected = ({ state, check }: ExampleVersionView): boolean =>
  state === "passed" && Object.keys(check.expect).join() === "equals";

/**
 * What should come out, what does, and what it was like before a fix. `showsActual` is for when the
 * owner has to judge: an example that passes is as expected.
 */
export function Outcome(props: { version: ExampleVersionView; showsActual: boolean; t: Messages }) {
  const { version, showsActual, t } = props;
  const { check, state, result, caught } = version;
  const expected = <Expected check={check} t={t} />;
  if (!result || !(showsActual || caught)) return expected;
  const isCurrent = state !== "changed" && state !== "not-run";
  const isSame = isAsExpected(version);
  const name = isCurrent ? (caught ? t.exNow : t.exActual) : t.exLastSeen;
  const actual = (
    <Printed
      label={isSame ? `${name}${t.exAsExpected}` : name}
      text={actualText(result.output, check, t)}
    />
  );
  if (!caught) {
    return isSame ? (
      actual
    ) : (
      <div className={SIDE_BY_SIDE}>
        {expected}
        {actual}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {!isSame && expected}
      <div className={SIDE_BY_SIDE}>
        <Printed label={t.exBefore} text={actualText(caught.output, check, t)} />
        {actual}
      </div>
    </div>
  );
}

function Wording(props: { title: string; version: ExampleVersionView; t: Messages }) {
  const { title, version, t } = props;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="caption-3 text-[var(--pl-text-secondary)]">{title}</span>
      <ExampleState example={version} t={t} />
    </div>
  );
}

const COLUMN = "min-w-0 space-y-2 rounded-lg border border-[var(--pl-border)] p-2.5";

/** A confirmed example next to the wording an agent proposes instead. */
export function TwoWordings(props: {
  current: ExampleVersionView;
  proposal: ExampleVersionView & { quote?: string };
  t: Messages;
}) {
  const { current, proposal, t } = props;
  const { quote, result } = proposal;
  const runsAlike = describeCheck(t, current.check).run === describeCheck(t, proposal.check).run;
  return (
    <div className="space-y-2.5">
      {quote && (
        <p className="caption-2 break-words text-[var(--pl-text-primary)]">
          {t.exYouSaid}“{quote}”
        </p>
      )}
      {runsAlike && <HowItRuns check={current.check} t={t} />}
      <div className={SIDE_BY_SIDE}>
        <div className={COLUMN}>
          <Wording title={t.exOldWording} version={current} t={t} />
          {!runsAlike && <HowItRuns check={current.check} t={t} />}
          <Expected check={current.check} t={t} />
        </div>
        <div className={COLUMN}>
          <Wording title={t.exNewWording} version={proposal} t={t} />
          {proposal.title !== current.title && (
            <p className="caption-4 text-[var(--pl-text-primary)]">{proposal.title}</p>
          )}
          {!runsAlike && <HowItRuns check={proposal.check} t={t} />}
          <Expected check={proposal.check} t={t} />
          {result && !isAsExpected(proposal) && (
            <Printed label={t.exActual} text={actualText(result.output, proposal.check, t)} />
          )}
        </div>
      </div>
    </div>
  );
}

export function RefusalNote({ refusal }: { refusal: Refusal }) {
  return (
    <div role="alert" className={`caption-4 rounded-lg border px-2.5 py-1.5 ${TONE.warn}`}>
      <p>{refusal.text}</p>
      {refusal.detail && (
        <p className="caption-5 mt-0.5 font-mono break-words opacity-70">{refusal.detail}</p>
      )}
    </div>
  );
}
