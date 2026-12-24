import type React from "react";
import { useState } from "react";
import type { Refusal } from "../exampleChanges";
import { type ExampleDraft, type ExampleField, type ExampleForm, toRequest } from "../exampleForm";
import type { Messages } from "../i18n";
import { RefusalNote } from "./ExampleParts";
import { SMALL_BUTTON } from "./JournalPanel";
import { INPUT } from "./RuleParts";

/** With `rows` it takes several lines, and that many at least. */
type Field = [
  name: ExampleField | "title" | "request" | "paths",
  label: keyof Messages,
  rows?: number,
];

const MAIN: Record<ExampleForm["kind"], Field[]> = {
  command: [["run", "exFieldRun", 1]],
  http: [
    ["request", "exFieldRequest"],
    ["serve", "exFieldServe"],
  ],
};
const MORE: Record<ExampleForm["kind"], Field[]> = {
  command: [
    ["prepare", "exFieldPrepare"],
    ["input", "exInput", 1],
    ["excludes", "exFieldExcludes", 1],
    ["json", "exFieldJson", 1],
    ["stderr", "exFieldStderr", 1],
    ["exitCode", "exFieldExitCode"],
    ["timeoutSec", "exFieldTimeout"],
  ],
  http: [
    ["prepare", "exFieldPrepare"],
    ["headers", "exFieldHeaders", 1],
    ["body", "exBody", 1],
    ["json", "exFieldJson", 1],
    ["excludes", "exFieldExcludes", 1],
    ["status", "exFieldStatus"],
    ["port", "exFieldPort"],
    ["timeoutSec", "exFieldTimeout"],
  ],
};

const MAX_ROWS = 12;
/** Roughly what fits into one line of a box. */
const LINE_LENGTH = 72;

function rowsFor(text: string, atLeast: number): number {
  const lines = text.split("\n").map((line) => Math.max(1, Math.ceil(line.length / LINE_LENGTH)));
  const needed = lines.reduce((sum, count) => sum + count, 0);
  return Math.min(MAX_ROWS, Math.max(atLeast, needed));
}

/** Writes one example. What is typed lives with the caller, so that it outlasts this form. */
export const ExampleEditor: React.FC<{
  draft: ExampleDraft;
  onChange: (draft: ExampleDraft) => void;
  onSave: (request: ReturnType<typeof toRequest>) => Promise<Refusal | undefined>;
  onCancel: () => void;
  t: Messages;
  /** What it says by now, when that is not what the owner started from. */
  children?: React.ReactNode;
}> = ({ draft, onChange, onSave, onCancel, t, children }) => {
  const { before, now } = draft;
  const [isSaving, setIsSaving] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | undefined>();
  const [isOpen, setIsOpen] = useState(() => MORE[now.kind].some(([name]) => now[name] !== ""));

  const change = (part: Partial<ExampleForm>) => onChange({ ...draft, now: { ...now, ...part } });

  const save = async () => {
    let request: ReturnType<typeof toRequest>;
    try {
      request = toRequest(now, before);
    } catch {
      setRefusal({ text: t.exErrJson });
      return;
    }
    setIsSaving(true);
    setRefusal(await onSave(request));
    setIsSaving(false);
  };

  const field = ([name, label, rows]: Field) => {
    const shared = {
      value: now[name],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        change({ [name]: e.target.value }),
      className: `${INPUT} ${name === "title" ? "" : "font-mono"}`,
    };
    return (
      <label key={name} className="caption-5 block text-[var(--pl-text-secondary)]">
        {t[label]}
        {rows ? (
          <textarea rows={rowsFor(now[name], rows)} {...shared} />
        ) : (
          <input type="text" {...shared} />
        )}
      </label>
    );
  };

  const isComplete =
    now.title.trim() !== "" && MAIN[now.kind].every(([name]) => now[name].trim() !== "");

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {refusal && <RefusalNote refusal={refusal} />}
      {children}
      <fieldset disabled={isSaving} className="min-w-0 space-y-3">
        {!before && (
          <div className="inline-flex rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5">
            {(
              [
                ["command", t.exKindCommand],
                ["http", t.exKindHttp],
              ] as const
            ).map(([kind, label]) => (
              <button
                key={kind}
                type="button"
                aria-pressed={now.kind === kind}
                onClick={() => change({ kind })}
                className={`motion-surface caption-4 rounded-md px-3 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                  now.kind === kind
                    ? "bg-[var(--pl-surface-hover)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                    : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {field(["title", "exFieldTitle"])}
        {MAIN[now.kind].map(field)}
        <div className="space-y-1.5">
          {!now.isSilent && field(["equals", "exFieldEquals", 3])}
          <label className="caption-5 flex cursor-pointer items-center gap-1.5 text-[var(--pl-text-secondary)]">
            <input
              type="checkbox"
              checked={now.isSilent}
              onChange={(e) => change({ isSilent: e.target.checked })}
              className="h-3.5 w-3.5 accent-[var(--pl-accent)]"
            />
            {t.exFieldSilent}
          </label>
        </div>
        {!now.isSilent && field(["contains", "exFieldContains", 1])}
        {field(["paths", "rulesPathsInput", 1])}
        <details open={isOpen} onToggle={(e) => setIsOpen(e.currentTarget.open)}>
          <summary className="caption-4 cursor-pointer text-[var(--pl-text-muted)]">
            {t.exMoreOptions}
          </summary>
          <div className="mt-2 space-y-3">{MORE[now.kind].map(field)}</div>
        </details>
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <p className="caption-5 mr-auto text-[var(--pl-text-muted)]">{t.exSaveNote}</p>
          <button type="button" className={SMALL_BUTTON} onClick={onCancel}>
            {t.cancel}
          </button>
          <button type="submit" className={SMALL_BUTTON} disabled={!isComplete}>
            {t.rulesSaveBtn}
          </button>
        </div>
      </fieldset>
    </form>
  );
};
