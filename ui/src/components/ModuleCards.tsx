import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useKeptDraft } from "../drafts";
import { type CardGroups, countAttached, describeDoneGroup, fill } from "../home";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import type { RuleDesk } from "../ruleTable";
import { type DraftedNode, describeChecks, describeNode } from "../statusLines";
import type { AreaCard, Attached, CardsView, ReconciledNode } from "../types";
import { FoldSection } from "./HomeParts";
import { SMALL_BUTTON } from "./JournalPanel";
import { INPUT } from "./RuleParts";
import { StatusLines } from "./StatusLines";

/**
 * What the project is made of, one card each.
 *
 * <ModuleCards groups={groupCards(nodes, cards)} cards={cards} drafted={drafted} … />
 */
export interface ModuleCardsProps {
  groups: CardGroups;
  cards: CardsView;
  drafted: ReadonlyMap<string, DraftedNode>;
  desk: RuleDesk;
  apiBase: string;
  locale: Locale;
  canWrite: boolean;
  onOpenNode: (nodeId: string) => void;
  onOpenArea: (areaId: string) => void;
  onOpenProject: () => void;
}

export const Grid = ({ children }: { children: React.ReactNode }) => (
  <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</ul>
);

const Group = (props: { title: string | undefined; count: number; children: React.ReactNode }) => (
  <div className="space-y-3">
    {props.title && (
      <h3 className="title-4 px-1 text-[var(--pl-text-secondary)]">
        {props.title}
        <span className="ml-2 font-normal text-[var(--pl-text-faint)] tabular-nums">
          {props.count}
        </span>
      </h3>
    )}
    <Grid>{props.children}</Grid>
  </div>
);

/** The whole card opens it, but only its name is the button, so that it can hold others. */
function Card(props: {
  name: string;
  line?: string;
  isFailing: boolean;
  counts: string;
  onOpen: () => void;
  menu?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { name, line, isFailing, counts, onOpen, menu, children } = props;
  const edge = isFailing
    ? "border-[var(--pl-badge-danger-dot)]"
    : "border-[var(--pl-border)] hover:border-[var(--pl-border-strong)]";
  return (
    <li
      className={`motion-surface relative flex min-w-0 flex-col gap-3 rounded-2xl border bg-[var(--pl-surface-elevated)] p-4 shadow-[var(--pl-shadow-card)] ${edge}`}
    >
      <div className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 flex-1">
          <button
            type="button"
            onClick={onOpen}
            className="title-4 line-clamp-2 w-full break-words text-left font-semibold text-[var(--pl-text-primary)] after:absolute after:inset-0 after:rounded-2xl focus:outline-none focus-visible:after:ring-2 focus-visible:after:ring-[var(--pl-ring-focus)]"
          >
            {name}
          </button>
        </h4>
        {menu}
      </div>
      {line && <p className="caption-5 line-clamp-1 text-[var(--pl-text-muted)]">{line}</p>}
      <div className="mt-auto space-y-2">
        {children}
        {counts && (
          <p className="caption-5 pl-4 text-[var(--pl-text-faint)] tabular-nums">{counts}</p>
        )}
      </div>
    </li>
  );
}

export function MilestoneCard(props: {
  node: ReconciledNode;
  draft?: DraftedNode;
  attached?: Attached;
  locale: Locale;
  onOpen: () => void;
}) {
  const { node, draft, attached, locale, onOpen } = props;
  const t = MESSAGES[locale];
  const { checks, owner } = describeNode(t, node, locale, draft);
  // The heading above them says already that they are there.
  const isPlain = !draft && node.humanState === "existing";
  const note = owner?.note;
  return (
    <Card
      name={node.title}
      line={node.summary}
      isFailing={checks.tone === "danger"}
      counts={countAttached(t, attached)}
      onOpen={onOpen}
    >
      <StatusLines
        checks={checks}
        owner={isPlain ? (note ? { text: note, tone: "neutral" } : null) : owner}
      />
    </Card>
  );
}

const MENU_ITEM =
  "motion-surface caption-4 block w-full rounded-lg px-3 py-2 text-left break-words text-[var(--pl-text-primary)] hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] disabled:opacity-50";

/** What the owner can do with the card of an area: rename it, or put two of them together. */
function AreaMenu(props: {
  area: AreaCard;
  others: AreaCard[];
  desk: RuleDesk;
  t: Messages;
  onRename: () => void;
}) {
  const { area, others, desk, t, onRename } = props;
  const [step, setStep] = useState<"closed" | "menu" | "merge">("closed");
  const box = useRef<HTMLDivElement | null>(null);
  const isOpen = step !== "closed";

  useEffect(() => {
    if (!isOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setStep("closed");
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, [isOpen]);

  const target = { id: area.id, base: area.base };
  const send = (body: object) => {
    setStep("closed");
    void desk.act("/api/areas", body);
  };
  return (
    <div
      ref={box}
      className="relative z-10 -mt-1 -mr-1"
      onKeyDown={(e) => {
        if (e.key === "Escape") setStep("closed");
      }}
    >
      <button
        type="button"
        aria-label={fill(t.areaMenuLabel, { name: area.name })}
        aria-expanded={isOpen}
        disabled={desk.isBusy}
        onClick={() => setStep(isOpen ? "closed" : "menu")}
        className="motion-surface title-4 inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
      >
        ⋯
      </button>
      {isOpen && (
        <div className="absolute top-full right-0 z-20 mt-1 w-56 rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-1 shadow-[var(--pl-shadow-modal)]">
          {step === "menu" ? (
            <>
              <button
                type="button"
                className={MENU_ITEM}
                onClick={() => {
                  setStep("closed");
                  onRename();
                }}
              >
                {t.areaRename}
              </button>
              {others.length > 0 && (
                <button type="button" className={MENU_ITEM} onClick={() => setStep("merge")}>
                  {t.areaMerge}
                </button>
              )}
              {area.isNamed && (
                <button
                  type="button"
                  className={MENU_ITEM}
                  onClick={() => send({ action: "remove", ...target })}
                >
                  {t.areaReset}
                </button>
              )}
            </>
          ) : (
            <>
              <p className="caption-5 px-3 py-1.5 text-[var(--pl-text-faint)]">{t.areaMergeWith}</p>
              <div className="workbench-scroll max-h-56 overflow-y-auto">
                {others.map(({ id, base, name }) => (
                  <button
                    key={id}
                    type="button"
                    className={MENU_ITEM}
                    onClick={() => send({ action: "merge", items: [target, { id, base }] })}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** The name of an area while the owner writes it. */
interface NameDraft {
  areaId: string;
  name: string;
  was: string;
}

function RenameArea(props: {
  area: AreaCard;
  name: string;
  desk: RuleDesk;
  t: Messages;
  onChange: (name: string) => void;
  onDone: () => void;
}) {
  const { area, name, desk, t, onChange, onDone } = props;
  const save = async () => {
    const { id, base } = area;
    if (await desk.act("/api/areas", { action: "rename", id, base, name })) onDone();
  };
  return (
    <li className="rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-4">
      <form
        className="space-y-2.5"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="caption-5 block text-[var(--pl-text-secondary)]">
          {t.areaNameLabel}
          <input
            type="text"
            value={name}
            // Only right after it was opened: coming back to the page must not scroll here.
            autoFocus={name === area.name}
            onChange={(e) => onChange(e.target.value)}
            className={INPUT}
          />
        </label>
        <div className="flex justify-end gap-1.5">
          <button type="button" className={SMALL_BUTTON} onClick={onDone}>
            {t.cancel}
          </button>
          <button
            type="submit"
            className={SMALL_BUTTON}
            disabled={desk.isBusy || !name.trim() || name === area.name}
          >
            {t.rulesSaveBtn}
          </button>
        </div>
      </form>
    </li>
  );
}

export const ModuleCards: React.FC<ModuleCardsProps> = (props) => {
  const { groups, cards, drafted, desk, apiBase, locale, canWrite } = props;
  const { open, waiting, others, done, existing } = groups;
  const hasMilestones = open.length + waiting.length + done.length + existing.length > 0;
  const t = MESSAGES[locale];
  const [renaming, setRenaming] = useKeptDraft<NameDraft>(
    `${apiBase}:area`,
    ({ name, was }) => name !== was,
  );
  const isGone = renaming !== null && !cards.areas.some(({ id }) => id === renaming.areaId);
  useEffect(() => {
    if (isGone) setRenaming(null);
  }, [isGone, setRenaming]);

  const milestone = (node: ReconciledNode) => (
    <MilestoneCard
      key={node.id}
      node={node}
      draft={drafted.get(node.id)}
      attached={cards.milestones[node.id]}
      locale={locale}
      onOpen={() => props.onOpenNode(node.id)}
    />
  );

  const part = (area: AreaCard) => {
    const { id, name, paths, isNamed, changedFiles, checks } = area;
    if (renaming?.areaId === id) {
      return (
        <RenameArea
          key={id}
          area={area}
          name={renaming.name}
          desk={desk}
          t={t}
          onChange={(typed) => setRenaming({ ...renaming, name: typed })}
          onDone={() => setRenaming(null)}
        />
      );
    }
    const changed = changedFiles.length > 0 && fill(t.areaChanged, { n: changedFiles.length });
    // A card that grew by itself is called like its folder already.
    const line = [isNamed && paths.join(", "), changed].filter(Boolean).join(" · ");
    return (
      <Card
        key={id}
        name={name}
        line={line}
        isFailing={checks.level === "failed"}
        counts={countAttached(t, area.attached)}
        onOpen={() => props.onOpenArea(id)}
        menu={
          canWrite && (
            <AreaMenu
              area={area}
              others={cards.areas.filter((other) => other.id !== id)}
              desk={desk}
              t={t}
              onRename={() => setRenaming({ areaId: id, name, was: name })}
            />
          )
        }
      >
        <StatusLines checks={describeChecks(t, checks)} />
      </Card>
    );
  };

  const wholeProject = (
    <Card
      key="project"
      name={t.homeWholeProject}
      isFailing={cards.project.checks.level === "failed"}
      counts={countAttached(t, cards.project)}
      onOpen={props.onOpenProject}
    >
      <StatusLines checks={describeChecks(t, cards.project.checks)} />
    </Card>
  );

  return (
    <>
      {open.length > 0 && (
        <Group title={t.homeOpenGroup} count={open.length}>
          {open.map(milestone)}
        </Group>
      )}
      {waiting.length > 0 && (
        <Group
          title={
            // What was begun once comes first.
            waiting[0]?.humanState === "unfinished" ? t.homeUnfinishedGroup : t.homeWaitingGroup
          }
          count={waiting.length}
        >
          {waiting.map(milestone)}
        </Group>
      )}
      {others.length > 0 && (
        // Without milestones there is nothing they are other than.
        <Group title={hasMilestones ? t.homeOtherGroup : undefined} count={others.length}>
          {others.map(({ area }) => (area ? part(area) : wholeProject))}
        </Group>
      )}
      {done.length > 0 && (
        <FoldSection isSub title={describeDoneGroup(t, done)}>
          <Grid>{done.map(milestone)}</Grid>
        </FoldSection>
      )}
    </>
  );
};
