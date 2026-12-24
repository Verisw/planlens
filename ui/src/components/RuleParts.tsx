import type React from "react";
import { useState } from "react";
import { useKeptDraft } from "../drafts";
import { describePaths, fill } from "../home";
import type { Messages } from "../i18n";
import { fieldsFrom, type RuleDesk, type RuleDraft, type RuleFields } from "../ruleTable";
import { splitPaths } from "../typedLists";
import type {
  DeadEnd,
  ExampleView,
  RecentChange,
  RuleTable,
  RuleVersion,
  RuleView,
  RuleViolation,
} from "../types";
import { FoldRow, Rows } from "./HomeParts";
import { DANGER_BUTTON, SMALL_BUTTON, TONE } from "./JournalPanel";
import { RuleViolations } from "./RuleViolations";

/**
 * The standing rules and dead ends, in parts. All of them work on one `useRuleTable`.
 *
 * <RuleList rules={inForce} desk={desk} canWrite examples={examples} violations={[]} t={t} />
 */
interface PartProps {
  desk: RuleDesk;
  canWrite: boolean;
  t: Messages;
}

export const INPUT =
  "caption-4 mt-1 w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none";
const BODY = "body-6 whitespace-pre-line break-words text-[var(--pl-text-primary)]";
const MUTED = "caption-5 break-words text-[var(--pl-text-muted)]";
const BUTTONS = "flex flex-wrap items-center gap-1.5";
/** The journal keeps at most this much of an exception and would cut the rest off. */
const NOT_FOR_MAX = 1_000;

const Badge = ({ text, tone }: { text: string; tone: keyof typeof TONE }) => (
  <span className={`caption-5 rounded-full border px-2 py-0.5 ${TONE[tone]}`}>{text}</span>
);

/** A button that asks once more before it does something that takes something away. */
export function ConfirmButton(props: { label: string; confirm: string; onConfirm: () => void }) {
  const [armed, setArmed] = useState(false);
  return (
    <button
      type="button"
      className={armed ? DANGER_BUTTON : SMALL_BUTTON}
      onBlur={() => setArmed(false)}
      onClick={() => {
        setArmed(!armed);
        if (armed) props.onConfirm();
      }}
    >
      {armed ? props.confirm : props.label}
    </button>
  );
}

/** Opens the one editor there is. Typed text is never thrown away for another rule. */
export function EditButton(props: {
  desk: RuleDesk;
  label: string;
  draft: Omit<RuleDraft, "now">;
  t: Messages;
}) {
  const { desk, label, draft, t } = props;
  return (
    <button
      type="button"
      className={SMALL_BUTTON}
      disabled={desk.hasTyped}
      title={desk.hasTyped ? t.rulesOneAtATime : undefined}
      onClick={() => desk.open(draft)}
    >
      {label}
    </button>
  );
}

export const RuleEditor: React.FC<{ desk: RuleDesk; t: Messages }> = ({ desk, t }) => {
  const { draft, table, isBusy } = desk;
  if (!draft || !table) return null;
  const { now, start } = draft;
  const length = Array.from(now.text.trim()).length;
  const left = table.maxChars - length;
  // An older text that is already too long may stay as long as it is not touched.
  const tooLong = left < 0 && (draft.whole || now.text !== start.text);
  const notForLeft = NOT_FOR_MAX - now.notFor.trim().length;
  const notForTooLong = notForLeft < 0 && (draft.whole || now.notFor !== start.notFor);
  const currentText = table.rules.find((rule) => rule.label === draft.id)?.current.text;
  const input = (name: keyof RuleFields, label: string, rows: number) => (
    <label className="caption-5 block text-[var(--pl-text-secondary)]">
      {label}
      <textarea
        rows={rows}
        value={now[name]}
        // Only right after it was opened: coming back to the page must not scroll here.
        autoFocus={name === "text" && !desk.hasTyped}
        onChange={(e) => desk.type({ [name]: e.target.value })}
        className={INPUT}
      />
    </label>
  );
  const leftNote = (n: number, tooMuch?: string) => (
    <p className={`caption-5 ${n < 0 ? "text-[var(--pl-badge-danger-text)]" : MUTED}`}>
      {(n < 0 && tooMuch) || fill(t.rulesCharsLeft, { n })}
    </p>
  );
  return (
    <form
      className="space-y-2 rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface)] p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void desk.save();
      }}
    >
      {draft.error && (
        <p role="alert" className={`caption-4 rounded-lg border px-2.5 py-1.5 ${TONE.warn}`}>
          {draft.error}
        </p>
      )}
      {draft.error && currentText !== undefined && currentText !== start.text && (
        <p className={MUTED}>
          {t.rulesNowReads}
          {currentText}
        </p>
      )}
      <fieldset disabled={isBusy} className="min-w-0 space-y-2">
        {input("text", t.rulesTextLabel, 3)}
        {leftNote(left)}
        {input("paths", t.rulesPathsInput, 1)}
        {input("notFor", t.rulesNotForInput, 1)}
        {leftNote(notForLeft, t.rulesNotForTooLong)}
        {input("forbid", t.rulesForbidInput, 2)}
        <div className="flex justify-end gap-1.5">
          <button type="button" className={SMALL_BUTTON} onClick={desk.close}>
            {t.cancel}
          </button>
          <button
            type="submit"
            className={SMALL_BUTTON}
            disabled={isBusy || !length || tooLong || notForTooLong}
          >
            {t.rulesSaveBtn}
          </button>
        </div>
      </fieldset>
    </form>
  );
};

function RuleDetails({ version, t }: { version: RuleVersion; t: Messages }) {
  const { paths, notFor, forbid = [] } = version;
  return (
    <div className={MUTED}>
      <div>
        {t.rulesPathsLabel}
        {paths.length > 0 ? paths.join(", ") : t.rulesWholeProject}
      </div>
      {notFor && (
        <div>
          {t.rulesNotForLabel}
          {notFor}
        </div>
      )}
      {forbid.length > 0 && (
        <div>
          {t.rulesForbidLabel}
          <span className="font-mono">{forbid.join(" · ")}</span>
        </div>
      )}
    </div>
  );
}

function Version(props: {
  title?: string;
  version: RuleVersion;
  /** Its text is all that differs from the version next to it. */
  isBrief?: boolean;
  t: Messages;
}) {
  const { title, version, isBrief, t } = props;
  return (
    <div className="min-w-0 space-y-1">
      {title && <div className="caption-5 text-[var(--pl-text-faint)]">{title}</div>}
      <p className={BODY}>{version.text}</p>
      {!isBrief && <RuleDetails version={version} t={t} />}
    </div>
  );
}

const sameDetails = (a: RuleVersion, b: RuleVersion): boolean =>
  JSON.stringify([a.paths, a.notFor ?? "", a.forbid ?? []]) ===
  JSON.stringify([b.paths, b.notFor ?? "", b.forbid ?? []]);

const SIDE_BY_SIDE = "grid grid-cols-1 gap-3 sm:grid-cols-2";

/** Where the editor for a rule can be open. */
export const placeOf = {
  conflict: ({ ruleId }: RuleView) => `conflict:${ruleId}`,
  recent: ({ ruleId }: RecentChange) => `recent:${ruleId}`,
  forgotten: ({ label }: RuleTable["forgotten"][number]) => `forgotten:${label}`,
  rule: ({ ruleId }: RuleView) => `rule:${ruleId}`,
  lesson: ({ id }: RuleTable["oldLessons"][number]) => `lesson:${id}`,
  add: "new",
};

/** The versions of a rule that disagree, for the owner to write down which one holds. */
export function RuleConflict({ rule, desk, canWrite, t }: PartProps & { rule: RuleView }) {
  const key = placeOf.conflict(rule);
  return (
    <div className="space-y-3">
      <div className={SIDE_BY_SIDE}>
        {rule.conflicts.map((version, index) => (
          <Version
            key={version.id}
            title={fill(t.rulesVersionN, { n: index + 1 })}
            version={version}
            t={t}
          />
        ))}
      </div>
      {desk.draft?.key === key ? (
        <RuleEditor desk={desk} t={t} />
      ) : (
        canWrite && (
          <EditButton
            desk={desk}
            label={t.rulesMergeBtn}
            draft={{
              key,
              id: rule.label,
              base: rule.base,
              whole: true,
              start: fieldsFrom(rule.current),
            }}
            t={t}
          />
        )
      )}
    </div>
  );
}

function RecentChangeRow({ item, desk, canWrite, t }: PartProps & { item: RecentChange }) {
  const { label, base, before, after, hasLeftPlan, versionIds } = item;
  const key = placeOf.recent(item);
  const isRetired = after.status === "retired";
  return (
    <li className="space-y-3 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="caption-5 font-mono text-[var(--pl-text-faint)]">{label}</span>
        {hasLeftPlan && <Badge text={t.rulesLeftPlanBadge} tone="warn" />}
        {!before && !hasLeftPlan && <Badge text={t.rulesNewBadge} tone="neutral" />}
        {isRetired && <Badge text={t.rulesRetiredBadge} tone="neutral" />}
      </div>
      {before ? (
        <div className={SIDE_BY_SIDE}>
          <Version
            title={t.rulesBefore}
            version={before}
            isBrief={sameDetails(before, after)}
            t={t}
          />
          <Version title={t.rulesAfter} version={after} t={t} />
        </div>
      ) : (
        <Version version={after} t={t} />
      )}
      {hasLeftPlan && <p className={MUTED}>{t.rulesLeftPlanNote}</p>}
      {after.reason && <p className={MUTED}>{after.reason}</p>}
      {item.merged.map((old) => (
        <p key={old.label} className={MUTED}>
          {t.rulesMergedLabel}
          {old.label} {old.text}
        </p>
      ))}
      {canWrite && (
        <div className={BUTTONS}>
          <button
            type="button"
            className={SMALL_BUTTON}
            disabled={desk.isBusy}
            onClick={() => void desk.act("/api/rules", { action: "seen", versionIds })}
          >
            {t.rulesSeenBtn}
          </button>
          {hasLeftPlan ? (
            <ConfirmButton
              label={t.rulesRetireBtn}
              confirm={t.rulesRetireConfirm}
              onConfirm={() => void desk.act("/api/rules", { action: "retire", id: label, base })}
            />
          ) : (
            <button
              type="button"
              className={SMALL_BUTTON}
              disabled={desk.isBusy}
              onClick={() =>
                void desk.act("/api/rules", {
                  action: "undo",
                  id: label,
                  base,
                  to: before?.id ?? null,
                })
              }
            >
              {t.rulesUndoBtn}
            </button>
          )}
          <EditButton
            desk={desk}
            label={t.rulesEditBtn}
            // Saving a retired rule brings it back, so its text goes along.
            draft={{ key, id: label, base, whole: isRetired, start: fieldsFrom(after) }}
            t={t}
          />
        </div>
      )}
      {desk.draft?.key === key && <RuleEditor desk={desk} t={t} />}
    </li>
  );
}

/** What agents changed since the owner last looked. */
export function RecentChanges({ items, ...rest }: PartProps & { items: RecentChange[] }) {
  return (
    <Rows>
      {items.map((item) => (
        <RecentChangeRow key={item.ruleId} item={item} {...rest} />
      ))}
    </Rows>
  );
}

/** What the owner said and nobody wrote down. */
export function ForgottenRequests(props: PartProps & { items: RuleTable["forgotten"] }) {
  const { items, desk, canWrite, t } = props;
  return (
    <Rows>
      {items.map((item) => {
        const key = placeOf.forgotten(item);
        return (
          <li key={item.label} className="space-y-3 px-4 py-3.5">
            <p className={BODY}>{item.text}</p>
            {canWrite && (
              <div className={BUTTONS}>
                <EditButton
                  desk={desk}
                  label={t.rulesKeepBtn}
                  draft={{
                    key,
                    from: [item.label],
                    whole: true,
                    start: fieldsFrom({ text: item.text }),
                  }}
                  t={t}
                />
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  disabled={desk.isBusy}
                  onClick={() => void desk.act("/api/rules", { action: "retire", id: item.label })}
                >
                  {t.rulesDismissBtn}
                </button>
              </div>
            )}
            {desk.draft?.key === key && <RuleEditor desk={desk} t={t} />}
          </li>
        );
      })}
    </Rows>
  );
}

function RuleRow(
  props: PartProps & { rule: RuleView; examples: ExampleView[]; violations: RuleViolation[] },
) {
  const { rule, desk, canWrite, examples, violations, t } = props;
  const { label, current } = rule;
  const key = placeOf.rule(rule);
  const isDisputed = rule.conflicts.length > 0;
  const count = examples.filter(({ rules }) => rules.some((it) => it.label === label)).length;
  const own = violations.filter(({ ruleId }) => ruleId === label || ruleId === rule.ruleId);
  return (
    <FoldRow
      title={current.text}
      holdsDraft={desk.draft?.key === key}
      meta={
        <>
          {isDisputed && (
            <span className="text-[var(--pl-badge-warn-text)]">{t.rulesConflictBadge}</span>
          )}
          {own.length > 0 && (
            <span className="text-[var(--pl-badge-warn-text)]">
              {fill(t.rulesMaybeBroken, { n: own.length })}
            </span>
          )}
          {rule.cameWithRepository && <span>{t.rulesFromRepository}</span>}
          {rule.isUnsorted && <span>{t.rulesUnsortedBadge}</span>}
          {count > 0 && <span>{fill(t.rulesExamples, { n: count })}</span>}
          <span className="break-all">{describePaths(t, current.paths)}</span>
        </>
      }
    >
      <RuleDetails version={current} t={t} />
      <p className={MUTED}>
        <span className="mr-3 font-mono">{label}</span>
        {count > 0 ? fill(t.rulesExamples, { n: count }) : t.rulesNoExamples}
      </p>
      {own.length > 0 && <RuleViolations items={own} t={t} />}
      {isDisputed ? (
        <RuleConflict rule={rule} desk={desk} canWrite={canWrite} t={t} />
      ) : (
        canWrite &&
        desk.draft?.key !== key && (
          <div className={BUTTONS}>
            <EditButton
              desk={desk}
              label={t.rulesChangeBtn}
              draft={{ key, id: label, base: rule.base, whole: false, start: fieldsFrom(current) }}
              t={t}
            />
            <ConfirmButton
              label={t.rulesRetireBtn}
              confirm={t.rulesRetireConfirm}
              onConfirm={() =>
                void desk.act("/api/rules", { action: "retire", id: label, base: rule.base })
              }
            />
          </div>
        )
      )}
      {desk.draft?.key === key && <RuleEditor desk={desk} t={t} />}
    </FoldRow>
  );
}

const MAX_RULES = 10;

/** One line per rule; opening one shows everything and what can be done with it. */
export function RuleList(
  props: PartProps & { rules: RuleView[]; examples: ExampleView[]; violations: RuleViolation[] },
) {
  const { rules, ...rest } = props;
  const [showsAll, setShowsAll] = useState(false);
  // Two more would take the place of the line that says there are two more.
  const isLong = rules.length > MAX_RULES + 1;
  const isHidden = (rule: RuleView, i: number) =>
    isLong && !showsAll && i >= MAX_RULES && rest.desk.draft?.key !== placeOf.rule(rule);
  const shown = rules.filter((rule, i) => !isHidden(rule, i));
  return (
    <Rows>
      {shown.map((rule) => (
        <RuleRow key={rule.ruleId} rule={rule} {...rest} />
      ))}
      {shown.length < rules.length && (
        <li>
          <button
            type="button"
            onClick={() => setShowsAll(true)}
            className="motion-surface caption-4 w-full px-4 py-3 text-left text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {fill(rest.t.homeShowRest, { n: rules.length - shown.length })}
          </button>
        </li>
      )}
    </Rows>
  );
}

/** Rules that were dropped or folded into others. */
export function GoneRules({ rules, t }: { rules: RuleView[]; t: Messages }) {
  return (
    <ul className="space-y-2 px-4 opacity-80">
      {rules.map((rule) => (
        <li key={rule.ruleId}>
          <p className="caption-5 break-words text-[var(--pl-text-secondary)]">
            <span className="mr-2 font-mono text-[var(--pl-text-faint)]">{rule.label}</span>
            {rule.current.text}
          </p>
          {(rule.replacedBy || rule.current.reason) && (
            <p className={MUTED}>{rule.replacedBy ? t.rulesMergedInto : rule.current.reason}</p>
          )}
        </li>
      ))}
    </ul>
  );
}

/** What was tried and did not work. */
export function DeadEndList({ items, desk, canWrite, t }: PartProps & { items: DeadEnd[] }) {
  return (
    <Rows>
      {items.map((item) => (
        <FoldRow
          key={item.id}
          title={item.text}
          meta={item.unconfirmed ? t.homeUnconfirmed : describePaths(t, item.files)}
        >
          {item.reason && <p className={BODY}>{item.reason}</p>}
          {item.files.length > 0 && (
            <p className={MUTED}>
              {t.homeFilesLabel}
              {item.files.join(", ")}
            </p>
          )}
          {canWrite && (
            <div className={BUTTONS}>
              {item.unconfirmed && <ConfirmDeadEnd item={item} desk={desk} t={t} />}
              <DropDeadEnd item={item} desk={desk} t={t} />
            </div>
          )}
        </FoldRow>
      ))}
    </Rows>
  );
}

type DeadEndProps = { item: DeadEnd; desk: RuleDesk; t: Messages };

const ConfirmDeadEnd = ({ item, desk, t }: DeadEndProps) => (
  <button
    type="button"
    className={SMALL_BUTTON}
    disabled={desk.isBusy}
    onClick={() => void desk.act("/api/deadends", { action: "confirm", id: item.id })}
  >
    {t.rulesConfirmBtn}
  </button>
);

const DropDeadEnd = ({ item, desk, t }: DeadEndProps) => (
  <ConfirmButton
    label={t.rulesRetireBtn}
    confirm={t.rulesRetireConfirm}
    onConfirm={() => void desk.act("/api/deadends", { action: "retract", id: item.id })}
  />
);

/** What the program saw being taken out after a failure, for the owner to judge. */
export function NoticedDeadEnds({ items, desk, canWrite, t }: PartProps & { items: DeadEnd[] }) {
  return (
    <Rows>
      {items.map((item) => (
        <li key={item.id} className="space-y-3 px-4 py-3.5">
          <div className="space-y-1">
            <p className={BODY}>{item.text}</p>
            {item.reason && <p className={MUTED}>{item.reason}</p>}
            {item.files.length > 0 && <p className={MUTED}>{item.files.join(", ")}</p>}
          </div>
          {canWrite && (
            <div className={BUTTONS}>
              <ConfirmDeadEnd item={item} desk={desk} t={t} />
              <DropDeadEnd item={item} desk={desk} t={t} />
            </div>
          )}
        </li>
      ))}
    </Rows>
  );
}

const EMPTY_DEAD_END = { text: "", reason: "", files: "" };
type DeadEndForm = typeof EMPTY_DEAD_END;
export const deadEndDraftKey = (apiBase: string) => `${apiBase}:dead-end`;

export function AddDeadEnd({
  apiBase,
  desk,
  t,
}: Omit<PartProps, "canWrite"> & { apiBase: string }) {
  const [form, setForm] = useKeptDraft<DeadEndForm>(deadEndDraftKey(apiBase), (typed) =>
    Object.values(typed).some((value) => value.trim() !== ""),
  );
  if (!form) {
    return (
      <button type="button" className={SMALL_BUTTON} onClick={() => setForm(EMPTY_DEAD_END)}>
        {t.rulesAddBtn}
      </button>
    );
  }
  const save = async () => {
    const { text, reason, files } = form;
    const body = { action: "add", text, reason, files: splitPaths(files) };
    if (await desk.act("/api/deadends", body)) setForm(null);
  };
  return (
    <form
      className="space-y-2 rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface)] p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <fieldset disabled={desk.isBusy} className="min-w-0 space-y-2">
        {(
          [
            ["text", t.rulesDeadEndText],
            ["reason", t.rulesDeadEndReason],
            ["files", t.rulesDeadEndFiles],
          ] as const
        ).map(([name, label]) => (
          <label key={name} className="caption-5 block text-[var(--pl-text-secondary)]">
            {label}
            <input
              type="text"
              value={form[name]}
              onChange={(e) => setForm({ ...form, [name]: e.target.value })}
              className={INPUT}
            />
          </label>
        ))}
        <div className="flex justify-end gap-1.5">
          <button type="button" className={SMALL_BUTTON} onClick={() => setForm(null)}>
            {t.cancel}
          </button>
          <button
            type="submit"
            className={SMALL_BUTTON}
            disabled={desk.isBusy || !form.text.trim() || !form.reason.trim()}
          >
            {t.rulesDeadEndAdd}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

/** Notes of older versions that nobody has sorted. */
export function OldNotes({
  items,
  desk,
  canWrite,
  t,
}: PartProps & { items: RuleTable["oldLessons"] }) {
  return (
    <Rows>
      {items.map((item) => {
        const key = placeOf.lesson(item);
        return (
          <FoldRow key={item.id} title={item.text} holdsDraft={desk.draft?.key === key}>
            {canWrite && desk.draft?.key !== key && (
              <div className={BUTTONS}>
                <EditButton
                  desk={desk}
                  label={t.rulesConvertBtn}
                  draft={{
                    key,
                    lessonId: item.id,
                    whole: true,
                    start: fieldsFrom({ text: item.text, paths: item.files }),
                  }}
                  t={t}
                />
                <button
                  type="button"
                  className={SMALL_BUTTON}
                  disabled={desk.isBusy}
                  onClick={() => void desk.act("/api/journal/retract", { id: item.id })}
                >
                  {t.rulesArchiveBtn}
                </button>
              </div>
            )}
            {desk.draft?.key === key && <RuleEditor desk={desk} t={t} />}
          </FoldRow>
        );
      })}
    </Rows>
  );
}
