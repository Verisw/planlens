import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { BlueprintGraph, computeEffectiveReworkDetails } from "./components/BlueprintGraph";
import { CommandPalette } from "./components/CommandPalette";
import { ContextModal } from "./components/ContextModal";
import { DeliveryModal } from "./components/DeliveryModal";
import { FleetOverview, labelOfProblem } from "./components/FleetOverview";
import { HomeView, type Opened } from "./components/HomeView";
import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileCodeIcon,
  GitBranchIcon,
  MoonIcon,
  PlanLensLogoIcon,
  PlayIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SunIcon,
  XIcon,
} from "./components/Icons";
import { LaunchProjectModal } from "./components/LaunchProjectModal";
import { NewRequirementModal } from "./components/NewRequirementModal";
import { NodeInspector, UnifiedDiffView } from "./components/NodeInspector";
import { MapNotes } from "./components/OtherWork";
import { PlanOffer } from "./components/PlanOffer";
import { hintFor, isAboutAddress, StaleNotice } from "./components/StaleNotice";
import { useContextHealth } from "./contextHealth";
import { describeDispatch, requestOutcome, type ToastKind } from "./dispatchOutcome";
import {
  dropKeptDrafts,
  hasUnsavedText,
  keptDrafts,
  UnsavedPrompt,
  useLeaveGuard,
  useUnsaved,
} from "./drafts";
import { changeExamples, isOutdated, type Refusal } from "./exampleChanges";
import { listHomelessExamples } from "./exampleForm";
import {
  type ExampleChoice,
  followOwnChange,
  listMoved,
  listWaiting,
  markSeen,
  type OwnChange,
  setTick,
  toConfirm,
  updateSeen,
} from "./examples";
import { countBroken, nameOf, placeOf, useFleet } from "./fleet";
import { attentionOf, canMoveBase, isBrokenNow, listCardIds } from "./home";
import {
  getDemoBlueprintText,
  getDemoExamples,
  getDemoGeneralNotes,
  getDemoNodes,
  getDemoNodeTitle,
  type Locale,
  loadInitialLocale,
  MESSAGES,
  persistLocale,
} from "./i18n";
import { inTurn } from "./oneAtATime";
import { useIsSeen, useProjectFeed } from "./projectFeed";
import { useRerun } from "./rerun";
import { explainConflict, listHomeless, rebaseAnswer } from "./reviewConflicts";
import { presetRunner } from "./runners";
import { followSelection } from "./selection";
import { ask, baseOf, nameOwnProject, projectAt, reasonOf, ServiceError } from "./service";
import { type DraftedNode, fill, hasBegun, listAttention } from "./statusLines";
import { applyTheme, loadInitialTheme, persistTheme, type StudioTheme } from "./theme";
import {
  type DispatchOutcome,
  type ExampleView,
  type FleetServerStatus,
  isDecisionEqual,
  isFinished,
  loadPreferredRunnerModel,
  type NodeSignoff,
  type NodeSignoffAction,
  type ReapedTerminalInfo,
  type ReconciledNode,
  type ReviewConflict,
  type ReviewDecision,
  type RunnersResponse,
  type ScopeDriftExplanation,
  type VerifyResponse,
  type WorkbenchSnapshot,
} from "./types";
import { chooseVerdict, type Drafts, findUnsaved, type SetAside } from "./unsaved";

const CONFIRMED_CMDS_STORAGE_KEY = "planlens:confirmed-verify-cmds";

function loadConfirmedCommands(): Set<string> {
  try {
    const raw = window.sessionStorage.getItem(CONFIRMED_CMDS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return new Set(parsed.filter((item): item is string => typeof item === "string"));
    }
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
  return new Set();
}

function persistConfirmedCommands(cmds: Set<string>): void {
  try {
    window.sessionStorage.setItem(CONFIRMED_CMDS_STORAGE_KEY, JSON.stringify(Array.from(cmds)));
  } catch {
    // Ignore storage errors
  }
}

/** What to save: everything, what is about one milestone, or one answer. */
interface SaveOptions {
  nodeId?: string;
  answer?: ReviewDecision;
  submitToTerminal: boolean;
  extra?: { dispatchRunnerId: string; dispatchModel?: string };
}

const DANGER_BADGE =
  "border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]";
const WARN_BADGE =
  "border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]";

/** How many things wait. Red only when something is broken. */
const CountBadge = ({ n, isBroken }: { n: number; isBroken: boolean }) =>
  n > 0 && (
    <span
      className={`caption-3 shrink-0 rounded-full border px-1.5 py-0 tabular-nums ${
        isBroken ? "border-transparent bg-[var(--pl-badge-danger-dot)] text-[#FFFFFF]" : WARN_BADGE
      }`}
    >
      {n}
    </span>
  );

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(loadInitialLocale);
  const t = MESSAGES[locale];
  const [theme, setTheme] = useState<StudioTheme>(loadInitialTheme);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: StudioTheme = prev === "dark" ? "light" : "dark";
      applyTheme(next);
      persistTheme(next);
      return next;
    });
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"fleet" | "map" | "home">("home");
  /** What the panel on the home page shows. */
  const [opened, setOpened] = useState<Opened | null>(null);
  const closePanel = useCallback(() => setOpened(null), []);
  const pendingSelectNodeIdRef = useRef<string | null>(null);
  /** Null as long as the page shows the project its address belongs to. */
  const [chosenId, setChosenId] = useState<string | null>(null);
  const ownId = projectAt("") ?? null;
  const activeWorkspaceId = chosenId ?? ownId;
  const apiBase = chosenId === null || chosenId === ownId ? "" : baseOf(chosenId);

  const handleChangeLocale = useCallback((next: Locale) => {
    setLocale(next);
    persistLocale(next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    document.title = t.pageTitle;
  }, [locale, t.pageTitle]);

  const [draftDecisions, setDraftDecisions] = useState<Record<string, ReviewDecision>>({});
  const [draftSignoffs, setDraftSignoffs] = useState<Drafts["verdicts"]>({});
  const [rawImpactNodeIds, setRawImpactNodeIds] = useState<string[]>([]);
  const drafts = useMemo(
    (): Drafts => ({ answers: draftDecisions, verdicts: draftSignoffs }),
    [draftDecisions, draftSignoffs],
  );
  /** What was written with the other verdict, by milestone. */
  const [asideNotes, setAsideNotes] = useState<Record<string, SetAside>>({});
  /** What the owner wants to tell the AI in addition, by milestone, until it is dispatched. */
  const [dispatchExtras, setDispatchExtras] = useState<Record<string, string>>({});
  useUnsaved(Object.values(dispatchExtras).some((text) => text.trim() !== ""));
  /** Which waiting examples go along when a milestone is accepted, by milestone. */
  const [exampleChoices, setExampleChoices] = useState<Record<string, ExampleChoice>>({});
  const [saveProblem, setSaveProblem] = useState<{ title: string; lines: string[] } | null>(null);
  // What the page showed when each draft was started; a later refresh does not move it.
  const seenAtRef = useRef(new Map<string, string | null>());
  /** What a draft is about, for when that has left the plan. */
  const draftNamesRef = useRef(new Map<string, string>());
  const seenNotesRef = useRef("");
  const savingRef = useRef(false);
  const leavingPageRef = useRef(false);
  const [draftGeneralNotes, setDraftGeneralNotes] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveToast, setSaveToast] = useState<{
    kind: ToastKind;
    text: string;
    showCopyAction?: boolean;
    showDispatchAction?: boolean;
  } | null>(null);

  const [verifyingNodeId, setVerifyingNodeId] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [pendingVerifyNode, setPendingVerifyNode] = useState<ReconciledNode | null>(null);
  const confirmedCmdsRef = useRef<Set<string>>(loadConfirmedCommands());

  const [driftModalFile, setDriftModalFile] = useState<string | null>(null);
  const [driftDiffState, setDriftDiffState] = useState<{
    loading: boolean;
    error: string | null;
    diff: string;
    explanation: ScopeDriftExplanation | null;
  }>({ loading: false, error: null, diff: "", explanation: null });
  const [driftTargetNodeId, setDriftTargetNodeId] = useState<string>("");
  const [driftRawDiffOpen, setDriftRawDiffOpen] = useState(true);

  const [copyFallbackText, setCopyFallbackText] = useState<string | null>(null);
  const fallbackTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [fleetOpen, setFleetOpen] = useState(false);
  const fleetContainerRef = useRef<HTMLDivElement | null>(null);
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const [newReqModalOpen, setNewReqModalOpen] = useState(false);
  const [launchModalOpen, setLaunchModalOpen] = useState(false);
  const [deliveryModalOpen, setDeliveryModalOpen] = useState(false);
  const [contextModalOpen, setContextModalOpen] = useState(false);
  const prevAttentionRef = useRef<number | null>(null);
  const [verifyStreamByNode, setVerifyStreamByNode] = useState<Record<string, string>>({});

  const showToast = useCallback((kind: ToastKind, text: string) => {
    setSaveToast({ kind, text });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setSaveToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const apiBaseRef = useRef(apiBase);
  apiBaseRef.current = apiBase;

  const isSeen = useIsSeen();
  const {
    fleet,
    setFleet,
    refresh: readFleet,
    waiting: fleetWaiting,
  } = useFleet({
    locale,
    place: !isSeen ? "unseen" : viewMode === "fleet" ? "shown" : "beside",
  });
  const rerun = useRerun({ apiBase, locale, onToast: showToast, onChanged: () => refresh() });
  const feed = useProjectFeed({
    apiBase,
    locale,
    // A run that was asked for here is followed to its end.
    isSeen: isSeen || rerun.progress !== null || verifyingNodeId !== null,
    onState: ({ nodes }) => {
      const before = snapshot?.nodes ?? [];
      const isPanelOpen = opened?.kind === "node";
      // A new request does not take the place of the milestone somebody is reading about.
      const wanted = isPanelOpen && before.length > 0 ? null : pendingSelectNodeIdRef.current;
      const known = { selected: selectedNodeId, wanted, before };
      const { selected, gone } = followSelection(nodes, known);
      const isOnItsWay = selected !== wanted && gone === undefined;
      pendingSelectNodeIdRef.current = isOnItsWay ? wanted : null;
      setSelectedNodeId(selected);
      if (gone === undefined || (viewMode !== "map" && !isPanelOpen)) return;
      if (isPanelOpen) closePanel();
      const listed = fleet.flatMap(({ attentionItems }) => attentionItems);
      const { title = gone } =
        before.find(({ id }) => id === gone) ?? listed.find(({ nodeId }) => nodeId === gone) ?? {};
      showToast("info", fill(t.nodeGone, { title }));
    },
    onActivity: rerun.note,
    onOutput: (nodeId, text) =>
      setVerifyStreamByNode((prev) => ({
        ...prev,
        [nodeId]: `${prev[nodeId] ?? ""}${text}`.slice(-16_000),
      })),
  });
  const { snapshot, trouble, read, expect } = feed;
  const refresh = () => {
    void read();
    void readFleet();
  };
  const contextHealth = useContextHealth({
    apiBase,
    locale,
    isShown: viewMode === "map" && isSeen,
    refreshKey: snapshot,
  });

  /** Changes something, and shows the state that comes with the answer. */
  const change = async <T extends Partial<WorkbenchSnapshot> & { snapshot?: WorkbenchSnapshot }>(
    route: string,
    body: object,
  ): Promise<T> => {
    const show = expect();
    const answer = await ask<T>({ apiBase, locale }, route, body);
    const next = answer.nodes ? (answer as unknown as WorkbenchSnapshot) : answer.snapshot;
    if (!next || !show(next)) void read();
    void readFleet();
    return answer;
  };

  const examples = useMemo(
    () => getDemoExamples(snapshot?.examples ?? [], snapshot?.mode.demo ?? false, locale),
    [snapshot, locale],
  );

  const savedGeneralNotes = snapshot?.review?.generalNotes ?? "";
  const displayedGeneralNotes =
    draftGeneralNotes !== null
      ? draftGeneralNotes
      : getDemoGeneralNotes(savedGeneralNotes, snapshot?.mode.demo ?? false, locale);

  const homeless = useMemo(
    () =>
      snapshot
        ? [
            ...listHomeless(
              t,
              snapshot,
              {
                ...{ answers: draftDecisions, signoffs: draftSignoffs },
                ...{ aside: asideNotes, extras: dispatchExtras },
              },
              draftNamesRef.current,
            ),
            ...listHomelessExamples(keptDrafts, snapshot.examples ?? [], listCardIds(snapshot)),
          ]
        : [],
    [snapshot, draftDecisions, draftSignoffs, asideNotes, dispatchExtras, t],
  );

  /** Whether there is something that can be saved. */
  const hasChanges = useMemo(
    () =>
      snapshot !== null &&
      ((draftGeneralNotes !== null && draftGeneralNotes !== savedGeneralNotes) ||
        snapshot.nodes.some((node) => findUnsaved(node, drafts))),
    [snapshot, drafts, draftGeneralNotes, savedGeneralNotes],
  );
  const isDirty = hasChanges || homeless.length > 0;
  const hasAsideNotes = Object.keys(asideNotes).length > 0;

  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (leavingPageRef.current) return;
      if (!isDirty && !hasAsideNotes && !hasUnsavedText()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty, hasAsideNotes]);

  // Auto-select fallback textarea when shown
  useEffect(() => {
    if (copyFallbackText !== null && fallbackTextareaRef.current) {
      fallbackTextareaRef.current.focus();
      fallbackTextareaRef.current.select();
    }
  }, [copyFallbackText]);

  // Fetch causal explanation & diff for scope drift modal
  useEffect(() => {
    if (driftModalFile === null) return;
    let cancelled = false;
    setDriftDiffState({
      loading: true,
      error: null,
      diff: "",
      explanation: null,
    });
    setDriftRawDiffOpen(true);

    const route = `/api/scope/explain?file=${encodeURIComponent(driftModalFile)}`;
    ask<ScopeDriftExplanation>({ apiBase, locale }, route)
      .then((data) => {
        if (!cancelled) {
          setDriftDiffState({
            loading: false,
            error: null,
            diff: data.diff,
            explanation: data,
          });
          setDriftTargetNodeId(
            data.suggestedNodeId || selectedNodeId || snapshot?.nodes[0]?.id || "",
          );
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setDriftDiffState({
            loading: false,
            error: reasonOf(err),
            diff: "",
            explanation: null,
          });
        }
      });

    return () => {
      cancelled = true;
    };
    // Not again when the project changes: that would undo what the owner has just chosen in it.
  }, [apiBase, driftModalFile, locale]);

  const stamp = useCallback(
    (key: string, name: string | undefined) => {
      if (name) draftNamesRef.current.set(key, name);
      if (!seenAtRef.current.has(key)) {
        seenAtRef.current.set(key, snapshot?.review?.reviewedAt ?? null);
      }
    },
    [snapshot],
  );

  const handleChangeGeneralNotes = useCallback(
    (notes: string) => {
      if (draftGeneralNotes === null) seenNotesRef.current = savedGeneralNotes;
      setDraftGeneralNotes(notes);
    },
    [draftGeneralNotes, savedGeneralNotes],
  );

  const dropAsideNotes = (nodeId: string) => setAsideNotes(({ [nodeId]: _, ...others }) => others);

  const handleUpdateDecision = useCallback(
    (decision: ReviewDecision) => {
      // If user reverted back to exact saved decision, clean up draft key
      const asked = snapshot?.nodes
        .flatMap((n) => n.assumptionStates)
        .find((a) => a.id === decision.assumptionId);
      const reverted = isDecisionEqual(decision, asked?.decision);
      const key = `d:${decision.assumptionId}`;
      if (reverted) seenAtRef.current.delete(key);
      else stamp(key, asked?.statement);
      setDraftDecisions((prev) => {
        const next = { ...prev };
        if (reverted) {
          delete next[decision.assumptionId];
        } else {
          next[decision.assumptionId] = decision;
        }
        return next;
      });
    },
    [snapshot, stamp],
  );

  /** Null takes the saved verdict back, undefined goes back to it. */
  const handleUpdateSignoff = useCallback(
    (nodeId: string, verdict?: NodeSignoff | null) => {
      const node = snapshot?.nodes.find(({ id }) => id === nodeId);
      if (!node) return;
      const verdicts: Drafts["verdicts"] = verdict === undefined ? {} : { [nodeId]: verdict };
      const isChange = findUnsaved(node, { answers: {}, verdicts }) !== undefined;
      const key = `s:${nodeId}`;
      if (isChange) stamp(key, node.title);
      else seenAtRef.current.delete(key);
      if (verdict === undefined) dropAsideNotes(nodeId);
      setDraftSignoffs(({ [nodeId]: _, ...others }) =>
        isChange ? { ...others, ...verdicts } : others,
      );
      setExampleChoices((prev) => {
        const choice = prev[nodeId];
        const isAccepting = isChange && verdict?.action === "accepted";
        return {
          ...prev,
          [nodeId]: isAccepting
            ? markSeen(choice, listWaiting(examples, node))
            : { ticks: choice?.ticks ?? {} },
        };
      });
    },
    [snapshot, stamp, examples],
  );

  const handleChooseVerdict = (nodeId: string, action: NodeSignoffAction) => {
    const node = snapshot?.nodes.find(({ id }) => id === nodeId);
    if (!node) return;
    const { verdict, aside } = chooseVerdict(
      node,
      action,
      draftSignoffs[nodeId],
      asideNotes[nodeId],
    );
    dropAsideNotes(nodeId);
    if (Object.keys(aside).length > 0) setAsideNotes((prev) => ({ ...prev, [nodeId]: aside }));
    handleUpdateSignoff(nodeId, verdict);
  };

  const handleTickExample = useCallback(
    (example: ExampleView, isOn: boolean) => {
      if (!selectedNodeId) return;
      setExampleChoices((prev) => ({
        ...prev,
        [selectedNodeId]: setTick(prev[selectedNodeId], example, isOn),
      }));
    },
    [selectedNodeId],
  );

  /** The version the owner accepted has a successor that says the same. */
  const handleExamplesChanged = (own?: OwnChange) => {
    if (own) {
      setExampleChoices((prev) =>
        Object.fromEntries(
          Object.entries(prev).map(([id, choice]) => [id, followOwnChange(choice, own)]),
        ),
      );
    }
    refresh();
  };

  /** False when the owner has to copy it by hand. Throws when a text that was awaited never came. */
  const copyTextToClipboard = useCallback(
    async (source: string | Promise<string>): Promise<boolean> => {
      try {
        if (typeof source === "string") {
          await navigator.clipboard.writeText(source);
        } else {
          // Safari only allows this right after the click, so the text may still be on its way.
          const item = new ClipboardItem({
            "text/plain": source.then((text) => new Blob([text], { type: "text/plain" })),
          });
          await navigator.clipboard.write([item]);
        }
        return true;
      } catch {
        // Not allowed, or an older browser.
      }
      setCopyFallbackText(await source);
      return false;
    },
    [],
  );

  /** The review as an agent gets it. That is about what is saved, so the rest is saved first. */
  const readFeedback = async (): Promise<string> => {
    if (hasChanges && !(await submitReview({ submitToTerminal: false }))) {
      throw new Error(t.copyNotSaved);
    }
    const { feedback } = await ask<{ feedback: string }>({ apiBase, locale }, "/api/feedback");
    return feedback;
  };

  const handleCopyFeedback = async () => {
    try {
      if (await copyTextToClipboard(readFeedback())) showToast("success", t.toastPromptCopied);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  const dropDraft = (key: string) => {
    const id = key.slice(2);
    const without = <T,>(drafts: Record<string, T>) => {
      const { [id]: _, ...rest } = drafts;
      return rest;
    };
    seenAtRef.current.delete(key);
    if (key.startsWith("d:")) setDraftDecisions(without);
    else if (key.startsWith("s:")) setDraftSignoffs(without);
    else if (key.startsWith("a:")) setAsideNotes(without);
    else if (key.startsWith("x:")) setDispatchExtras(without);
    else {
      dropKeptDrafts(key);
      void read();
    }
  };

  const discardDrafts = useCallback(() => {
    setDraftDecisions({});
    setDraftSignoffs({});
    setDraftGeneralNotes(null);
    setAsideNotes({});
    setDispatchExtras({});
    setExampleChoices({});
    dropKeptDrafts();
    setSaveProblem(null);
    seenAtRef.current.clear();
    draftNamesRef.current.clear();
  }, []);

  /**
   * Saves only what the owner touched here (all of it, one milestone's, or one
   * answer), each entry with what the page showed when they started on it. Drafts
   * stay unless the server says they were saved.
   */
  const save = async (options: SaveOptions): Promise<WorkbenchSnapshot | null> => {
    if (!snapshot) return null;
    const { nodeId, answer, submitToTerminal, extra } = options;
    const seenAt = (key: string) => seenAtRef.current.get(key) ?? null;
    const decisions: ReviewDecision[] = answer ? [answer] : [];
    const verdicts: Drafts["verdicts"] = {};
    for (const node of snapshot.nodes) {
      if (answer || (nodeId && node.id !== nodeId)) continue;
      const { answers = [], verdict } = findUnsaved(node, drafts) ?? {};
      decisions.push(...answers);
      if (verdict !== undefined) verdicts[node.id] = verdict;
    }
    const signoffs = Object.values(verdicts).filter((verdict) => verdict !== null);
    const cleared = Object.keys(verdicts).filter((id) => verdicts[id] === null);
    const notes =
      !nodeId && !answer && draftGeneralNotes !== null && draftGeneralNotes !== savedGeneralNotes
        ? draftGeneralNotes
        : null;
    const canChangeExamples = !snapshot.mode.demo && !snapshot.mode.readonly;
    const agreed = snapshot.nodes
      .filter(({ id }) => signoffs.some((s) => s.nodeId === id && s.action === "accepted"))
      .flatMap((node) => toConfirm(listWaiting(examples, node), exampleChoices[node.id]));

    savingRef.current = true;
    setSaving(true);
    try {
      if (canChangeExamples && agreed.length > 0) {
        const { refusal } = await changeExamples(
          { apiBase, locale },
          { action: "confirm", items: agreed },
        );
        if (refusal) {
          await explainExamples(refusal, agreed);
          return null;
        }
      }
      const show = expect();
      const updated = await ask<WorkbenchSnapshot>({ apiBase, locale }, "/api/review", {
        decisions: decisions.map((d) => ({ ...d, seenAt: seenAt(`d:${d.assumptionId}`) })),
        nodeSignoffs: signoffs.map((s) => ({ ...s, seenAt: seenAt(`s:${s.nodeId}`) })),
        ...(cleared.length > 0
          ? {
              clearNodeSignoffs: cleared.map((id) => ({ nodeId: id, seenAt: seenAt(`s:${id}`) })),
            }
          : {}),
        ...(notes !== null ? { generalNotes: notes, seenGeneralNotes: seenNotesRef.current } : {}),
        submitToTerminal,
        locale,
        ...extra,
      });
      if (apiBaseRef.current !== apiBase) return updated;
      const savedAt = updated.review?.reviewedAt ?? null;
      /** Anything edited while the save was on its way stays a draft, now based on this save. */
      const without = <T,>(prev: Record<string, T>, sent: Record<string, T>, kind: string) => {
        const next = { ...prev };
        for (const id of Object.keys(sent)) {
          const key = `${kind}:${id}`;
          if (next[id] !== sent[id]) seenAtRef.current.set(key, savedAt);
          else {
            delete next[id];
            seenAtRef.current.delete(key);
          }
        }
        return next;
      };
      const answers = Object.fromEntries(decisions.map((d) => [d.assumptionId, d]));
      let isShown = false;
      // At once, so that a save that waits for this one goes by what is left.
      flushSync(() => {
        isShown = show(updated);
        setDraftDecisions((prev) => without(prev, answers, "d"));
        setDraftSignoffs((prev) => without(prev, verdicts, "s"));
        for (const id of Object.keys(verdicts)) {
          dropAsideNotes(id);
          setExampleChoices(({ [id]: _, ...rest }) => rest);
        }
        if (notes !== null) {
          seenNotesRef.current = updated.review?.generalNotes ?? "";
          setDraftGeneralNotes((prev) => (prev === notes ? null : prev));
        }
      });
      if (!isShown) await read();
      void readFleet();
      return updated;
    } catch (err: unknown) {
      const { code, conflicts = [] } = err instanceof ServiceError ? err.answer : {};
      if (code === "REVIEW_CONFLICT") await explainConflicts(conflicts);
      else {
        const title =
          code === "REVIEW_BUSY"
            ? t.saveBusy
            : code === "REVIEW_NOT_RECORDED"
              ? t.saveNotRecorded
              : `${t.saveFailedPrefix}${reasonOf(err)}`;
        setSaveProblem({ title, lines: [] });
      }
      return null;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  // When its turn comes, a save goes by the drafts that are left then.
  const saveRef = useRef(save);
  saveRef.current = save;
  const [saveInTurn] = useState(inTurn);
  const submitReview = (options: SaveOptions): Promise<WorkbenchSnapshot | null> => {
    // Not later: by then this can say why the one before it failed.
    setSaveProblem(null);
    return saveInTurn(async () =>
      apiBaseRef.current === apiBase ? saveRef.current(options) : null,
    );
  };

  /** Nothing was saved: name the examples that are not what the owner accepted any more. */
  const explainExamples = async (refusal: Refusal, sent: Array<{ id: string; base: string }>) => {
    const latest = isOutdated(refusal) ? await read() : null;
    const lines = listMoved(t, sent, { shown: examples, latest: latest?.examples ?? [] });
    if (!latest || lines.length === 0) {
      setSaveProblem({
        title: refusal.code ? `${t.exAcceptRefused}${refusal.text}` : refusal.text,
        lines: refusal.detail ? [refusal.detail] : [],
      });
      return;
    }
    setExampleChoices((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, choice]) => [
          id,
          choice.seen ? updateSeen(choice, latest.examples ?? []) : choice,
        ]),
      ),
    );
    setSaveProblem({ title: t.exAcceptChanged, lines });
  };

  /** Someone else saved first: show what stands now; the next click knowingly replaces it. */
  const explainConflicts = async (conflicts: ReviewConflict[]) => {
    const latest = await read();
    if (!latest || !snapshot) {
      setSaveProblem({ title: `${t.saveFailedPrefix}${t.offline}`, lines: [] });
      return;
    }
    const lines = conflicts.map((conflict) => {
      const { kind, id = "" } = conflict;
      if (kind === "notes") {
        seenNotesRef.current = latest.review?.generalNotes ?? "";
      } else {
        const key = `${kind === "signoff" ? "s" : "d"}:${id}`;
        seenAtRef.current.set(key, latest.review?.reviewedAt ?? null);
      }
      if (kind === "decision") setDraftDecisions((prev) => rebaseAnswer(prev, id, latest));
      return explainConflict(t, conflict, {
        shown: snapshot,
        latest,
        answer: draftDecisions[id],
      });
    });
    setSaveProblem({ title: t.saveConflict, lines });
  };

  /** Nobody is working on it yet: stays on screen with the ways to hand the feedback over. */
  const offerHandOver = (kind: ToastKind, text: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setSaveToast({ kind, text, showCopyAction: true, showDispatchAction: true });
  };

  /** `isForAgent`: something was saved that somebody has to work on. */
  const showSaved = (updated: WorkbenchSnapshot, isForAgent = true) => {
    const reapedCount = (updated.reapedTerminals ?? []).filter((r) => r.ok).length;
    const reapedSuffix =
      reapedCount > 0
        ? ` · ${t.terminalReapedToastPrefix}${reapedCount}${t.terminalReapedToastSuffix}`
        : "";
    if (updated.mode.demo) {
      showToast("success", t.toastConfirmedDemo);
      return;
    }
    const dispatch = updated.delivery?.dispatch;
    if (!dispatch || (dispatch.status === "inbox" && !isForAgent)) {
      showToast("success", `${t.reviewSaved}${reapedSuffix}`);
      return;
    }
    const { kind, text } = describeDispatch(t, dispatch);
    // It is in the review, and in no inbox.
    const outcome = dispatch.status === "inbox" ? t.dispatchNobody : text;
    const message = `${t.reviewSaved}${outcome}${reapedSuffix}`;
    if (dispatch.status === "waiting_terminal" || dispatch.status === "sent") {
      showToast(kind, message);
    } else offerHandOver(kind, message);
  };

  const handleConfirmAndSend = async () => {
    if (!snapshot || savingRef.current) return;
    if (snapshot.mode.readonly) {
      await handleCopyFeedback();
      return;
    }
    setSaveToast(null);
    const isForAgent =
      Object.values(draftSignoffs).some((verdict) => verdict?.action === "rework") ||
      Object.keys(draftDecisions).length > 0 ||
      draftGeneralNotes !== null;
    const updated = await submitReview({ submitToTerminal: true });
    if (updated) showSaved(updated, isForAgent);
  };

  const handleSaveNodeDrafts = async (nodeId: string) =>
    (await submitReview({ nodeId, submitToTerminal: false })) !== null;

  /** Saves one answer at once. When that fails, it stays on the page like any other draft. */
  const handleDecide = async (decision: ReviewDecision) => {
    handleUpdateDecision(decision);
    const updated = await submitReview({ answer: decision, submitToTerminal: false });
    if (updated) showToast("success", feed.waiting > 0 ? t.homeSavedWaiting : t.reviewSaved);
  };

  const handleQuickDispatchFeedback = async () => {
    if (!snapshot || snapshot.mode.demo || snapshot.mode.readonly) return;
    try {
      const { runners = [] } = await ask<RunnersResponse>({ apiBase, locale }, "/api/runners");
      const chosen = presetRunner(runners.filter(({ kind }) => kind !== "terminal"));
      if (!chosen) {
        showToast("info", t.dispatchNobody);
        return;
      }
      const prefModel = chosen.supportsModelSelection ? loadPreferredRunnerModel(chosen.id) : "";
      const updated = await submitReview({
        submitToTerminal: true,
        extra: {
          dispatchRunnerId: chosen.id,
          ...(prefModel ? { dispatchModel: prefModel } : {}),
        },
      });
      if (updated) showSaved(updated);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  /** Puts away a lost verdict, or a task an AI did not do. */
  const handlePutAway = async (id: string) => {
    try {
      await change("/api/review/handled", { eventIds: [id] });
    } catch (err: unknown) {
      showToast("error", `${t.saveFailedPrefix}${reasonOf(err)}`);
      await read();
    }
  };

  const executeVerify = async (node: ReconciledNode) => {
    setVerifyError(null);
    setVerifyingNodeId(node.id);
    setVerifyStreamByNode((prev) => ({ ...prev, [node.id]: "" }));
    try {
      const target = { apiBase, locale };
      const { run } = await ask<VerifyResponse>(target, "/api/verify", { nodeId: node.id });
      const isPassed = run?.exitCode === 0;
      const hadFailed = (node.latestEvidence?.exitCode ?? 0) !== 0;
      const said = isPassed ? t.checkPassed : hadFailed ? t.checkStillFails : t.checkFailed;
      showToast(isPassed ? "success" : "error", fill(said, { title: node.title }));
    } catch (err: unknown) {
      const problem = `${t.checkNotRun}${reasonOf(err)}`;
      setVerifyError(problem);
      showToast("error", problem);
    }
    void readFleet();
    await read();
    setVerifyingNodeId(null);
  };

  const handleRequestVerify = (node: ReconciledNode) => {
    if (!node.verifyCmd) return;
    if (confirmedCmdsRef.current.has(node.verifyCmd)) void executeVerify(node);
    else setPendingVerifyNode(node);
  };

  const handleConfirmVerify = () => {
    if (!pendingVerifyNode?.verifyCmd) return;
    confirmedCmdsRef.current.add(pendingVerifyNode.verifyCmd);
    persistConfirmedCommands(confirmedCmdsRef.current);
    setPendingVerifyNode(null);
    void executeVerify(pendingVerifyNode);
  };

  const canWrite = Boolean(snapshot && !snapshot.mode.demo && !snapshot.mode.readonly);

  const handleAcceptScopeFile = async (file: string, targetNodeId?: string) => {
    if (!canWrite) return;
    const nodeId = targetNodeId || selectedNodeId;
    try {
      await change("/api/scope/accept", { file, ...(nodeId ? { nodeId } : {}) });
      showToast("success", `${t.toastScopeAcceptedPrefix}${file}`);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  const handleRebaseScope = async () => {
    if (!canWrite) return;
    try {
      const { git } = await change<WorkbenchSnapshot>("/api/scope/rebase", {});
      showToast("success", `${t.toastScopeRebasedPrefix}${git.baseRef.slice(0, 7)}`);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  const selectedNode = useMemo(() => {
    if (!snapshot || !selectedNodeId) return null;
    return snapshot.nodes.find((n) => n.id === selectedNodeId) ?? null;
  }, [snapshot, selectedNodeId]);

  const allNodeTitlesById = useMemo(() => {
    const map: Record<string, string> = {};
    if (!snapshot) return map;
    for (const n of snapshot.nodes) {
      map[n.id] = getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale);
    }
    return map;
  }, [snapshot, locale]);

  const effective = useMemo(
    () => computeEffectiveReworkDetails(snapshot?.nodes ?? [], draftDecisions, draftSignoffs),
    [snapshot, draftDecisions, draftSignoffs],
  );

  const shownNodes = useMemo(
    () => getDemoNodes(snapshot?.nodes ?? [], snapshot?.mode.demo ?? false, locale),
    [snapshot, locale],
  );
  const draftedNodes = useMemo(() => {
    const changed = shownNodes.filter(({ id }) => effective.touched.has(id));
    return new Map(
      changed.map((node): [string, DraftedNode] => {
        const unsaved = findUnsaved(node, drafts) ?? { answers: [] };
        const { verdict = node.humanSignoff } = unsaved;
        const humanState = effective.states.get(node.id) ?? node.humanState;
        const reworkDetails = effective.reworkDetailsByNode.get(node.id);
        const humanSignoff = verdict ?? undefined;
        return [node.id, { ...node, humanState, humanSignoff, reworkDetails, unsaved }];
      }),
    );
  }, [shownNodes, drafts, effective]);

  const waitingItems = useMemo(() => (snapshot ? attentionOf(snapshot).now : []), [snapshot]);

  const attentionNodes = useMemo(
    () => listAttention(snapshot?.nodes ?? [], effective.states),
    [snapshot, effective],
  );

  const highlightedImpactNodeIds = useMemo(() => {
    const result = new Set<string>();
    if (!snapshot || rawImpactNodeIds.length === 0) return result;
    const outgoing = new Map<string, string[]>();
    for (const edge of snapshot.edges) {
      const list = outgoing.get(edge.from);
      if (list) list.push(edge.to);
      else outgoing.set(edge.from, [edge.to]);
    }
    const queue = [...rawImpactNodeIds];
    while (queue.length > 0) {
      const current = queue.shift()!;
      if (result.has(current)) continue;
      result.add(current);
      for (const child of outgoing.get(current) ?? []) {
        if (!result.has(child)) queue.push(child);
      }
    }
    return result;
  }, [snapshot, rawImpactNodeIds]);

  const handleCloseNodeTerminal = async (nodeId: string, requestId?: string) => {
    if (!canWrite) return;
    try {
      const { reaped = [] } = await change<{
        reaped?: ReapedTerminalInfo[];
        snapshot?: WorkbenchSnapshot;
      }>("/api/terminals/gc", { nodeId, ...(requestId ? { requestId } : {}) });
      const failed = reaped.find((r) => !r.ok);
      if (failed) showToast("error", `${t.terminalCloseFailedToast}${failed.detail ?? ""}`);
      else showToast("success", t.terminalManualClosedToast);
    } catch (err: unknown) {
      showToast("error", `${t.terminalCloseFailedToast}${reasonOf(err)}`);
    }
  };

  const handleArchiveIteration = async () => {
    if (!canWrite) return;
    try {
      const { iteration } = await change<{
        iteration: { label: string };
        snapshot?: WorkbenchSnapshot;
      }>("/api/iterations/archive", { locale });
      showToast("success", `${t.iterationArchivedToastPrefix}${iteration.label}`);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  const handleFocusInOrca = async (workspaceId: string) => {
    try {
      await ask({ locale }, "/api/orca/activate", { workspaceId });
      const label = fleet.find((w) => w.workspaceId === workspaceId)?.blueprintTitle ?? workspaceId;
      showToast("success", `${t.orcaFocusedToast} ${label}`);
    } catch (err: unknown) {
      showToast("error", reasonOf(err));
    }
  };

  const leave = useLeaveGuard(() => isDirty || hasAsideNotes || hasUnsavedText());

  const detachWorkspace = async (workspaceId: string) => {
    try {
      const { name, selfShutdown, redirectUrl } = await ask<{
        name?: string;
        selfShutdown?: boolean;
        redirectUrl?: string | null;
      }>({ locale }, "/api/projects/detach", { workspaceId });
      const done = `${t.fleetDetachToastOk}${name || workspaceId}`;
      if (selfShutdown) {
        if (redirectUrl) {
          leavingPageRef.current = true;
          showToast("success", done);
          window.location.href = `${redirectUrl}?lang=${locale}`;
        } else {
          showToast("success", t.fleetDetachSelfStoppedToast);
          setFleet([]);
        }
        return;
      }
      if (activeWorkspaceId === workspaceId) {
        discardDrafts();
        setChosenId(null);
      }
      await readFleet();
      showToast("success", done);
    } catch (err: unknown) {
      showToast("error", `${t.fleetDetachToastErr}${reasonOf(err)}`);
    }
  };

  const handleDetachWorkspace = (targetWorkspaceId: string) => {
    // Detaching the project on screen, or the one serving this page, loses what is typed.
    if (targetWorkspaceId === activeWorkspaceId || targetWorkspaceId === ownId) {
      leave.guard(() => void detachWorkspace(targetWorkspaceId));
    } else {
      void detachWorkspace(targetWorkspaceId);
    }
  };

  // The one way to change project: from the list, the palette, or after attaching one.
  const handleSelectWorkspace = (targetWorkspaceId: string, nodeId?: string) => {
    // This address can belong to another project than when the page was opened.
    const owner = fleet.find(({ isCurrent }) => isCurrent)?.workspaceId ?? ownId;
    const isShown = targetWorkspaceId === activeWorkspaceId && owner === ownId;
    const show = () => {
      setFleetOpen(false);
      setVerifyError(null);
      setViewMode("home");
      setOpened(nodeId ? { kind: "node" } : null);
      pendingSelectNodeIdRef.current = nodeId ?? null;
      if (isShown) {
        if (nodeId) setSelectedNodeId(nodeId);
        return;
      }
      discardDrafts();
      setRawImpactNodeIds([]);
      setChosenId(targetWorkspaceId);
      if (owner !== ownId) {
        nameOwnProject(owner ?? undefined);
        feed.restart();
      }
    };
    if (isShown) show();
    else leave.guard(show);
  };
  // For callers that answer after a request, when this render's drafts are old.
  const selectWorkspaceRef = useRef(handleSelectWorkspace);
  selectWorkspaceRef.current = handleSelectWorkspace;

  // Escape closes what lies on top. The other dialogs do that themselves.
  const isCovered =
    cmdPaletteOpen ||
    newReqModalOpen ||
    launchModalOpen ||
    deliveryModalOpen ||
    contextModalOpen ||
    leave.asking;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (copyFallbackText !== null) {
        setCopyFallbackText(null);
      } else if (pendingVerifyNode !== null) {
        setPendingVerifyNode(null);
      } else if (driftModalFile !== null) {
        setDriftModalFile(null);
      } else if (!isCovered) {
        closePanel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [copyFallbackText, pendingVerifyNode, driftModalFile, isCovered, closePanel]);

  useEffect(() => {
    if (!fleetOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (fleetContainerRef.current && !fleetContainerRef.current.contains(e.target as Node)) {
        setFleetOpen(false);
      }
    };
    window.addEventListener("mousedown", onClickOutside);
    return () => window.removeEventListener("mousedown", onClickOutside);
  }, [fleetOpen]);

  const handleToggleNotify = useCallback(async () => {
    if (notifyEnabled) {
      setNotifyEnabled(false);
      return;
    }
    if (typeof Notification === "undefined") {
      return;
    }
    if (Notification.permission === "granted") {
      setNotifyEnabled(true);
      return;
    }
    if (Notification.permission !== "denied") {
      const perm = await Notification.requestPermission();
      setNotifyEnabled(perm === "granted");
    }
  }, [notifyEnabled]);

  /** Shows the details of a milestone: next to the graph, otherwise in the panel of the home page. */
  const showNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeId(nodeId);
      setVerifyError(null);
      if (viewMode === "map") return;
      setViewMode("home");
      setOpened({ kind: "node" });
    },
    [viewMode],
  );

  /** Opens where a task can be sent out again: its milestone, or the feedback as a whole. */
  const handleSendAgain = (nodeId?: string) => {
    if (nodeId === undefined) {
      offerHandOver("info", t.dispatchNobody);
      return;
    }
    showNode(nodeId);
    setOpened({ kind: "node", isSending: true });
  };

  const handleJumpToNextAttention = useCallback(() => {
    if (attentionNodes.length === 0) return;
    const currentIdx = attentionNodes.findIndex((n) => n.id === selectedNodeId);
    const nextIdx = (currentIdx + 1) % attentionNodes.length;
    showNode(attentionNodes[nextIdx]!.id);
  }, [attentionNodes, selectedNodeId, showNode]);

  // Global keyboard shortcuts: Cmd/Ctrl+K palette, 1/2/3 views, [/] node cycle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
        return;
      }
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable);
      if (isEditable || e.metaKey || e.ctrlKey || e.altKey || cmdPaletteOpen) {
        return;
      }
      if (e.key === "1") {
        setViewMode("fleet");
      } else if (e.key === "2") {
        setViewMode("map");
      } else if (e.key === "3") {
        setViewMode("home");
      } else if (e.key === "]" && snapshot && snapshot.nodes.length > 0) {
        const idx = snapshot.nodes.findIndex((n) => n.id === selectedNodeId);
        showNode(snapshot.nodes[(idx + 1) % snapshot.nodes.length]!.id);
      } else if (e.key === "[" && snapshot && snapshot.nodes.length > 0) {
        const idx = snapshot.nodes.findIndex((n) => n.id === selectedNodeId);
        const prevIdx = (idx - 1 + snapshot.nodes.length) % snapshot.nodes.length;
        showNode(snapshot.nodes[prevIdx]!.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [cmdPaletteOpen, snapshot, selectedNodeId, showNode]);

  const titleForTab = snapshot
    ? getDemoBlueprintText(snapshot.blueprint.title, snapshot.mode.demo, locale)
    : "";

  const waitingInAll = fleet.length > 1 ? fleetWaiting : waitingItems.length;

  // Dynamic browser tab badge & opt-in background alert
  useEffect(() => {
    if (!snapshot) return;
    const count = waitingInAll;
    const label = fleet.length > 1 ? "PlanLens" : `${titleForTab} — PlanLens`;
    document.title = count > 0 ? `[${count}] ${label}` : label;
    if (
      notifyEnabled &&
      prevAttentionRef.current !== null &&
      count > prevAttentionRef.current &&
      document.hidden &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        new Notification(`PlanLens: ${count} ${t.fleetNeedsAttentionSuffix}`, {
          body: titleForTab,
        });
      } catch {
        // Ignore browser notification errors
      }
    }
    prevAttentionRef.current = count;
  }, [
    snapshot,
    waitingInAll,
    fleet.length,
    titleForTab,
    notifyEnabled,
    t.fleetNeedsAttentionSuffix,
    t.pageTitle,
  ]);

  if (!snapshot && !trouble) {
    return (
      <div
        className="flex h-screen flex-col bg-[var(--pl-canvas)] text-[var(--pl-text-primary)]"
        role="status"
        aria-busy="true"
        aria-label={t.loadingWorkbench}
      >
        <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--pl-border)] bg-[var(--pl-header-bg)] px-4">
          <div className="flex items-center gap-3">
            <div className="skeleton-block h-8 w-8 rounded-lg" />
            <div className="skeleton-block h-5 w-44 rounded-md" />
          </div>
          <div className="hidden items-center gap-1 rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-1 sm:flex">
            <div className="skeleton-block h-7 w-20 rounded-lg" />
            <div className="skeleton-block h-7 w-20 rounded-lg" />
            <div className="skeleton-block h-7 w-20 rounded-lg" />
          </div>
          <div className="flex items-center gap-2">
            <div className="skeleton-block hidden h-8 w-16 rounded-lg sm:block" />
            <div className="skeleton-block h-8 w-28 rounded-lg" />
          </div>
        </div>
        <div className="mx-auto w-full max-w-[1100px] space-y-10 px-4 pt-7 sm:px-6">
          <div className="skeleton-block h-8 w-72 max-w-full rounded-lg" />
          <div className="skeleton-block h-40 rounded-2xl" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="skeleton-block h-32 rounded-2xl" />
            <div className="skeleton-block hidden h-32 rounded-2xl sm:block" />
            <div className="skeleton-block hidden h-32 rounded-2xl lg:block" />
          </div>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--pl-canvas)] px-4">
        <div className="motion-modal w-full max-w-md rounded-2xl border border-[var(--pl-badge-danger-border)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]">
          <div className="flex items-center gap-3">
            <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] text-[var(--pl-badge-danger-text)]">
              <AlertTriangleIcon className="h-5 w-5" />
            </span>
            <span className="title-3 font-semibold text-[var(--pl-text-primary)]">
              {t.unableToLoadTitle}
            </span>
          </div>
          <p className="body-6 mt-3 text-[var(--pl-text-secondary)]">{trouble?.error.message}</p>
          <p className="body-6 mt-1 text-[var(--pl-text-muted)]">
            {trouble && hintFor(t, trouble)}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={feed.restart}
              className="motion-surface button-sm inline-flex items-center gap-2 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              {t.retry}
            </button>
            {apiBase !== "" && (
              <button
                type="button"
                onClick={() => setChosenId(null)}
                className="motion-surface button-sm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                {t.loadBack}
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Without milestones nobody needs a base, and without git there is none.
  const { isGitRepo, baseRefIsLiteralHead, baseRef, warning: gitWarning } = snapshot.git;
  const baseWarning = baseRefIsLiteralHead
    ? isGitRepo && snapshot.nodes.length > 0 && t.baseRefLiteralWarning
    : gitWarning && fill(t.baseRefBadWarning, { ref: baseRef });
  const { goal } = snapshot.blueprint;
  const localizedGoal = goal && getDemoBlueprintText(goal, snapshot.mode.demo, locale);
  const { otherWork = [] } = snapshot;
  const notePlanRequested = (outcome: DispatchOutcome): void => {
    const { kind, text } = describeDispatch(t, outcome);
    showToast(kind, text);
    void read();
  };
  const localizedBlueprintTitle = getDemoBlueprintText(
    snapshot.blueprint.title,
    snapshot.mode.demo,
    locale,
  );
  const connection = trouble?.error.message ?? (feed.isLive ? t.sseLive : t.sseConnecting);

  const statusTooltip = [
    snapshot.git.isGitRepo ? snapshot.git.branch || t.detachedHead : "",
    `${t.sseStreamTitlePrefix}: ${connection}`,
    feed.waiting > 0
      ? `${t.terminalWaitingPrefix}${feed.waiting}${t.terminalWaitingSuffix}`
      : t.terminalReady,
  ]
    .filter(Boolean)
    .join(" · ");

  const copyLabel = hasChanges ? t.copySaveFirst : t.copyToAgentBtn;
  const hasNothingToSend = !snapshot.mode.readonly && !hasChanges && feed.waiting === 0;
  // Without milestones there is nothing to draw a graph of.
  const view = viewMode === "map" && snapshot.nodes.length === 0 ? "home" : viewMode;
  const tabs = [
    {
      id: "fleet" as const,
      label: t.viewTabFleet,
      badge: fleet.length > 1 ? fleet.reduce((sum, item) => sum + item.attentionCount, 0) : 0,
      isBroken: fleet.some((project) => countBroken(project) > 0),
    },
    ...(snapshot.nodes.length > 0
      ? [{ id: "map" as const, label: t.viewTabMap, badge: 0, isBroken: false }]
      : []),
    {
      id: "home" as const,
      label: t.viewTabHome,
      badge: waitingItems.length,
      isBroken: waitingItems.some(isBrokenNow),
    },
  ];

  const canMutateScope =
    !snapshot.mode.demo &&
    !snapshot.mode.readonly &&
    snapshot.blueprint.source === "blueprint-json";

  const drawInspector = (attached?: React.ReactNode) => (
    <NodeInspector
      node={selectedNode}
      draft={selectedNode ? draftedNodes.get(selectedNode.id) : undefined}
      hasBegun={selectedNode !== null && hasBegun(selectedNode, snapshot.git)}
      priorReviewDecisions={snapshot.review?.decisions ?? []}
      draftDecisions={draftDecisions}
      onUpdateDecision={handleUpdateDecision}
      onUpdateSignoff={handleUpdateSignoff}
      onHoverImpactNodeIds={setRawImpactNodeIds}
      allNodeTitlesById={allNodeTitlesById}
      work={otherWork.filter(({ nodeIds }) => nodeIds.includes(selectedNode?.id ?? ""))}
      nodes={shownNodes}
      edges={snapshot.edges}
      blueprintGoal={localizedGoal}
      onSelectNode={(nodeId) => {
        setSelectedNodeId(nodeId);
        setVerifyError(null);
        setOpened((panel) => (panel?.kind === "node" ? { kind: "node" } : panel));
      }}
      startsSending={opened?.kind === "node" && opened.isSending === true}
      mode={snapshot.mode}
      onRequestVerify={handleRequestVerify}
      verifyingNodeId={verifyingNodeId}
      verifyError={verifyError}
      liveVerifyOutput={selectedNode ? verifyStreamByNode[selectedNode.id] : undefined}
      generalNotes={displayedGeneralNotes}
      onChangeGeneralNotes={handleChangeGeneralNotes}
      onChooseVerdict={(action) => selectedNode && handleChooseVerdict(selectedNode.id, action)}
      attached={attached}
      dispatchExtra={dispatchExtras[selectedNode?.id ?? ""] ?? ""}
      onChangeDispatchExtra={(nodeId, text) => {
        draftNamesRef.current.set(`x:${nodeId}`, allNodeTitlesById[nodeId] ?? nodeId);
        setDispatchExtras((prev) => ({ ...prev, [nodeId]: text }));
      }}
      onSaveNodeDrafts={handleSaveNodeDrafts}
      onNextAttention={attentionNodes.length > 1 ? handleJumpToNextAttention : undefined}
      onCopyPrompt={() => void handleCopyFeedback()}
      copyLabel={copyLabel}
      onDispatched={(outcome) => {
        const { kind, text } = describeDispatch(t, outcome);
        showToast(kind, text);
        refresh();
      }}
      onFocusOrca={activeWorkspaceId ? () => void handleFocusInOrca(activeWorkspaceId) : undefined}
      onCloseTerminal={
        !snapshot.mode.demo && !snapshot.mode.readonly ? handleCloseNodeTerminal : undefined
      }
      onOpenDelivery={() => setDeliveryModalOpen(true)}
      isAllDone={
        snapshot.nodes.some(
          ({ humanState, iterationId }) => humanState !== "existing" && !iterationId,
        ) &&
        // Saved as that, and not about to be sent back.
        snapshot.nodes.every(({ id, humanState }) =>
          [humanState, effective.states.get(id) ?? humanState].every(isFinished),
        )
      }
      apiBase={apiBase}
      examples={examples}
      exampleChoice={exampleChoices[selectedNode?.id ?? ""]}
      onTickExample={handleTickExample}
      onExamplesChanged={handleExamplesChanged}
      onToast={showToast}
      locale={locale}
      isDemo={snapshot.mode.demo}
    />
  );

  return (
    <div className="flex h-screen flex-col bg-[var(--pl-canvas)] text-[var(--pl-text-primary)]">
      {/* Precision Translucent Studio Header; what hangs from it lies over the page below. */}
      <header className="relative z-40 shrink-0 border-b border-[var(--pl-border)] bg-[var(--pl-header-bg)] backdrop-blur-md">
        <div className="flex h-14 flex-nowrap items-center justify-between gap-2 px-3 sm:gap-3 sm:px-4">
          {/* 1. Brand + Project / Fleet Switcher */}
          <div ref={fleetContainerRef} className="relative flex min-w-0 flex-1 items-center gap-2">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]">
              <PlanLensLogoIcon className="h-5 w-5 text-[var(--pl-text-primary)]" />
            </span>
            <button
              type="button"
              onClick={() => {
                const next = !fleetOpen;
                setFleetOpen(next);
                if (next) void readFleet();
              }}
              aria-expanded={fleetOpen}
              className="motion-surface inline-flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-[var(--pl-surface-hover)] active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              title={t.fleetActiveTitle}
            >
              <span className="title-4 truncate font-semibold text-[var(--pl-text-primary)]">
                {localizedBlueprintTitle}
              </span>
              <ChevronDownIcon
                className={`motion-surface h-3.5 w-3.5 shrink-0 text-[var(--pl-text-faint)] ${
                  fleetOpen ? "rotate-180" : ""
                }`}
              />
            </button>

            {snapshot.git.isGitRepo && snapshot.git.branch && (
              <span className="caption-5 hidden shrink-0 items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-muted)] xl:inline-flex">
                <GitBranchIcon className="h-3 w-3 text-[var(--pl-text-faint)]" />
                <span className="max-w-36 truncate">{snapshot.git.branch}</span>
              </span>
            )}

            {snapshot.mode.demo && (
              <span className="caption-3 hidden shrink-0 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)] sm:inline-flex">
                {t.demoBadge}
              </span>
            )}
            {baseWarning && (
              <span
                className="shrink-0 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] p-1 text-[var(--pl-badge-warn-text)]"
                title={baseWarning}
              >
                <AlertTriangleIcon className="h-3.5 w-3.5" />
              </span>
            )}

            {fleetOpen && (
              <div className="motion-modal absolute left-0 top-full z-40 mt-2 w-80 overflow-hidden rounded-xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]">
                <div className="flex items-center justify-between border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2.5">
                  <span className="caption-3 text-[var(--pl-text-primary)]">
                    {t.fleetActiveTitle}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleToggleNotify()}
                    title={t.fleetNotifyTitle}
                    className={`motion-surface caption-4 rounded-full border px-2 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      notifyEnabled
                        ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    {notifyEnabled ? t.fleetNotifyActive : t.fleetNotifyToggle}
                  </button>
                </div>
                <div className="workbench-scroll max-h-72 divide-y divide-[var(--pl-border-subtle)] overflow-y-auto p-1">
                  {(() => {
                    const isUrgent = (i: FleetServerStatus) =>
                      i.isCurrent || i.attentionCount > 0 || i.problem !== undefined;
                    const urgent = fleet.filter(isUrgent);
                    const quiet = fleet.filter((i) => !isUrgent(i));
                    return (
                      <>
                        {urgent.map((item) => {
                          const isViewed = item.workspaceId === activeWorkspaceId;
                          return (
                            <button
                              key={`${item.workspaceId}-${item.port}`}
                              type="button"
                              onClick={() => handleSelectWorkspace(item.workspaceId)}
                              className={`motion-surface block w-full rounded-lg px-3 py-2 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                                isViewed
                                  ? "bg-[var(--pl-surface-hover)]"
                                  : "hover:bg-[var(--pl-surface)]"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="caption-3 truncate text-[var(--pl-text-primary)]">
                                  {nameOf(item)}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  {isViewed && (
                                    <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-1.5 py-0 text-[var(--pl-text-secondary)]">
                                      {t.fleetCurrentBadge}
                                    </span>
                                  )}
                                  {item.problem && (
                                    <span
                                      className={`caption-3 rounded-full border px-1.5 py-0 ${DANGER_BADGE}`}
                                    >
                                      {labelOfProblem(t, item.problem)}
                                    </span>
                                  )}
                                  {item.attentionCount > 0 && (
                                    <span
                                      className={`caption-3 rounded-full border px-1.5 py-0 tabular-nums ${countBroken(item) > 0 ? DANGER_BADGE : WARN_BADGE}`}
                                    >
                                      {item.attentionCount} {t.fleetNeedsAttentionSuffix}
                                    </span>
                                  )}
                                </div>
                              </div>
                              <div className="caption-5 mt-0.5 truncate font-mono text-[var(--pl-text-faint)]">
                                {placeOf(item)}
                              </div>
                            </button>
                          );
                        })}
                        {quiet.length > 0 && (
                          <div className="caption-4 bg-[var(--pl-surface)] px-3 py-1.5 text-[var(--pl-text-faint)]">
                            {t.fleetQuietSection}
                          </div>
                        )}
                        {quiet.map((item) => (
                          <button
                            key={`${item.workspaceId}-${item.port}`}
                            type="button"
                            onClick={() => handleSelectWorkspace(item.workspaceId)}
                            className="motion-surface flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                          >
                            <span className="caption-4 truncate">{nameOf(item)}</span>
                            <span className="caption-5 shrink-0 font-mono text-[var(--pl-text-faint)]">
                              {placeOf(item)}
                            </span>
                          </button>
                        ))}
                      </>
                    );
                  })()}
                </div>
              </div>
            )}
          </div>

          {/* 2. Three-Tab View Switcher (Fleet Cockpit · DAG · Focus) */}
          <div
            role="tablist"
            className="hidden shrink-0 items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface)] p-1 md:inline-flex"
          >
            {tabs.map((tab) => {
              const active = view === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(tab.id)}
                  className={`motion-surface caption-4 inline-flex items-center gap-1.5 rounded-lg px-3 py-1 whitespace-nowrap active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                    active
                      ? "bg-[var(--pl-surface-hover)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                      : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                  }`}
                >
                  <span>{tab.label}</span>
                  <CountBadge n={tab.badge} isBroken={tab.isBroken} />
                </button>
              );
            })}
          </div>

          {/* 3 & 4. Command Palette + Status + Theme + Language + Actions */}
          <div className="flex shrink-0 flex-nowrap items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => setCmdPaletteOpen(true)}
              aria-label={t.cmdPaletteOpenLabel}
              title={t.cmdPaletteOpenLabel}
              className="motion-surface caption-4 hidden h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2.5 text-[var(--pl-text-muted)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] lg:inline-flex"
            >
              <SearchIcon className="h-3.5 w-3.5" />
              <kbd className="caption-5 font-mono text-[var(--pl-text-faint)]">⌘K</kbd>
            </button>

            <span
              className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] sm:inline-flex"
              role="status"
              title={statusTooltip}
              aria-label={statusTooltip}
            >
              <span
                className={`inline-block h-2 w-2 rounded-full ${
                  feed.waiting > 0 && !trouble ? "animate-pulse" : ""
                }`}
                style={{
                  backgroundColor: trouble
                    ? "var(--pl-badge-danger-dot)"
                    : feed.isLive
                      ? "var(--pl-badge-success-dot)"
                      : "var(--pl-badge-neutral-dot)",
                }}
              />
            </span>

            <button
              type="button"
              onClick={handleToggleTheme}
              title={theme === "dark" ? t.themeSwitchToLight : t.themeSwitchToDark}
              aria-label={theme === "dark" ? t.themeSwitchToLight : t.themeSwitchToDark}
              className="motion-surface inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.96] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              {theme === "dark" ? (
                <SunIcon className="h-3.5 w-3.5" />
              ) : (
                <MoonIcon className="h-3.5 w-3.5" />
              )}
            </button>

            <div
              role="group"
              aria-label={t.languageSwitcherLabel}
              className="hidden items-center rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] p-0.5 sm:inline-flex"
            >
              {(
                [
                  { code: "zh", label: "中文" },
                  { code: "en", label: "EN" },
                ] as const
              ).map((option) => {
                const active = locale === option.code;
                return (
                  <button
                    key={option.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => handleChangeLocale(option.code)}
                    className={`motion-surface caption-3 rounded-md px-2 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] ${
                      active
                        ? "bg-[var(--pl-surface-hover)] text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                        : "text-[var(--pl-text-muted)] hover:text-[var(--pl-text-primary)]"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            {!snapshot.mode.demo && !snapshot.mode.readonly && (
              <button
                type="button"
                onClick={() => {
                  void readFleet();
                  setNewReqModalOpen(true);
                }}
                aria-label={t.newRequestBtn}
                className="motion-surface button-xsm inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-2 text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] sm:px-3"
              >
                <PlusIcon className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">{t.newRequestBtn}</span>
              </button>
            )}

            <button
              type="button"
              disabled={saving || hasNothingToSend}
              title={hasNothingToSend ? t.nothingToSave : undefined}
              onClick={() => void handleConfirmAndSend()}
              className={`motion-surface button-xsm inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-2 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${
                // It only stands out while something waits to be sent.
                isDirty || feed.waiting > 0
                  ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)] shadow-[var(--pl-shadow-card)] hover:bg-[var(--pl-cta-hover)]"
                  : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-primary)] hover:border-[var(--pl-border-strong)] hover:bg-[var(--pl-surface-hover)]"
              }`}
            >
              {isDirty && !snapshot.mode.readonly && (
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--pl-accent)]"
                  title={t.unsavedChanges}
                />
              )}
              {saving ? (
                <RefreshIcon className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CheckIcon className="h-3.5 w-3.5" />
              )}
              <span className="max-w-36 truncate sm:max-w-none">
                {saving
                  ? t.sendingToTerminal
                  : snapshot.mode.readonly
                    ? t.copyToAgentBtn
                    : feed.waiting > 0
                      ? t.confirmSendToTerminalCta
                      : t.saveFeedbackShortCta}
              </span>
            </button>
          </div>
        </div>

        {/* Compact mobile tab switcher */}
        <div className="flex items-center justify-center border-t border-[var(--pl-border-subtle)] bg-[var(--pl-surface)] px-3 py-1.5 md:hidden">
          <div
            role="tablist"
            className="inline-flex w-full max-w-sm items-center rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-0.5"
          >
            {tabs.map((tab) => {
              const active = view === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setViewMode(tab.id)}
                  className={`motion-surface caption-4 inline-flex flex-1 items-center justify-center gap-1 rounded-lg px-2 py-1 whitespace-nowrap ${
                    active
                      ? "bg-[var(--pl-surface-elevated)] font-semibold text-[var(--pl-text-primary)] shadow-[var(--pl-shadow-card)]"
                      : "text-[var(--pl-text-muted)]"
                  }`}
                >
                  <span>{tab.label}</span>
                  <CountBadge n={tab.badge} isBroken={tab.isBroken} />
                </button>
              );
            })}
          </div>
        </div>

        {trouble && (view !== "fleet" || isAboutAddress(trouble)) && (
          <StaleNotice trouble={trouble} locale={locale} />
        )}

        {saveProblem && (
          <div
            role="alert"
            className="flex items-start justify-between gap-2 border-t border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-4 py-2 text-[var(--pl-badge-danger-text)]"
          >
            <div className="caption-4 min-w-0 space-y-1 break-words">
              <p>{saveProblem.title}</p>
              {saveProblem.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
            <button
              type="button"
              aria-label={t.dismissNotification}
              onClick={() => setSaveProblem(null)}
              className="motion-surface rounded-lg p-1 hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
            >
              <XIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {homeless.length > 0 && (
          <section
            aria-label={t.homelessTitle}
            className="max-h-40 space-y-1 overflow-y-auto border-t border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-4 py-2 text-[var(--pl-badge-warn-text)]"
          >
            <p className="caption-4 font-semibold">{t.homelessTitle}</p>
            <ul className="space-y-1">
              {homeless.map(({ key, name, text }) => (
                <li key={key} className="caption-4 flex items-center justify-between gap-2">
                  <span className="min-w-0 whitespace-pre-line break-words">
                    {name}: {text}
                  </span>
                  <span className="flex shrink-0 gap-1.5">
                    <button
                      type="button"
                      onClick={() => void copyTextToClipboard(text)}
                      className="motion-surface rounded-lg border border-[var(--pl-badge-warn-border)] px-2 py-0.5 hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                    >
                      {t.homelessCopyBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => dropDraft(key)}
                      className="motion-surface rounded-lg border border-[var(--pl-badge-warn-border)] px-2 py-0.5 hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                    >
                      {t.homelessDropBtn}
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </header>

      <main
        className={
          view === "home"
            ? "relative min-h-0 flex-1 overflow-hidden"
            : "grid min-h-0 flex-1 grid-cols-1 gap-4 overflow-auto p-4 lg:grid-cols-12 lg:overflow-hidden"
        }
      >
        {view === "home" ? (
          <HomeView
            key={apiBase}
            snapshot={snapshot}
            nodes={shownNodes}
            examples={examples}
            drafted={draftedNodes}
            answers={draftDecisions}
            exampleChoices={exampleChoices}
            apiBase={apiBase}
            locale={locale}
            opened={opened}
            onOpen={setOpened}
            onClose={closePanel}
            onOpenNode={showNode}
            inspector={
              selectedNode && {
                nodeId: selectedNode.id,
                title: allNodeTitlesById[selectedNode.id] ?? selectedNode.title,
                draw: drawInspector,
              }
            }
            onJudge={(nodeId, action) => {
              handleChooseVerdict(nodeId, action);
              showNode(nodeId);
            }}
            onDecide={handleDecide}
            onRequestVerify={handleRequestVerify}
            verifyingNodeId={verifyingNodeId}
            onPutAway={handlePutAway}
            onSendAgain={handleSendAgain}
            staleSince={trouble?.since}
            checking={feed.checking}
            progress={rerun.progress}
            onRerun={() => void rerun.start(snapshot.nodes, examples)}
            onRebase={handleRebaseScope}
            onOpenContext={() => setContextModalOpen(true)}
            onOpenDelivery={() => setDeliveryModalOpen(true)}
            onPlanRequested={notePlanRequested}
            onChanged={refresh}
            onToast={showToast}
          />
        ) : view === "fleet" ? (
          <div className="min-h-[420px] lg:col-span-12 lg:min-h-0">
            <FleetOverview
              fleet={fleet}
              activeWorkspaceId={activeWorkspaceId}
              notifyEnabled={notifyEnabled}
              onToggleNotify={() => void handleToggleNotify()}
              onSelectWorkspace={handleSelectWorkspace}
              onOpenLaunchProject={
                !snapshot.mode.demo && !snapshot.mode.readonly
                  ? () => setLaunchModalOpen(true)
                  : undefined
              }
              onFocusInOrca={
                !snapshot.mode.demo && !snapshot.mode.readonly
                  ? (wsId) => void handleFocusInOrca(wsId)
                  : undefined
              }
              onDetachWorkspace={
                !snapshot.mode.demo && !snapshot.mode.readonly ? handleDetachWorkspace : undefined
              }
              locale={locale}
            />
          </div>
        ) : (
          <>
            <div
              className={`min-h-[420px] lg:min-h-0 ${selectedNode ? "lg:col-span-6" : "lg:col-span-12"}`}
            >
              <BlueprintGraph
                nodes={snapshot.nodes}
                edges={snapshot.edges}
                selectedNodeId={selectedNodeId}
                onSelectNode={(nodeId) => {
                  setSelectedNodeId(nodeId);
                  setVerifyError(null);
                }}
                highlightedImpactNodeIds={highlightedImpactNodeIds}
                draftDecisions={draftDecisions}
                draftSignoffs={draftSignoffs}
                scopeDriftFiles={snapshot.scopeDriftFiles}
                onOpenScopeDrift={() => {
                  const first = snapshot.scopeDriftFiles[0]?.path;
                  if (first) setDriftModalFile(first);
                }}
                attentionCount={waitingItems.length}
                goal={localizedGoal}
                requests={snapshot.requests}
                readonlyMode={snapshot.mode.readonly}
                onOpenContext={() => setContextModalOpen(true)}
                findingCount={contextHealth?.issues.length}
                onOpenDelivery={() => setDeliveryModalOpen(true)}
                iterations={snapshot.blueprint.iterations}
                onArchiveIteration={
                  !snapshot.mode.demo && !snapshot.mode.readonly
                    ? handleArchiveIteration
                    : undefined
                }
                work={otherWork}
                notes={
                  <MapNotes
                    work={otherWork}
                    gap={snapshot.mapGap}
                    nodes={shownNodes}
                    locale={locale}
                    offer={
                      canWrite && (
                        <PlanOffer
                          apiBase={apiBase}
                          locale={locale}
                          isPlanning={snapshot.live?.isPlanning === true}
                          isAgain
                          isBehind
                          onSent={notePlanRequested}
                        />
                      )
                    }
                  />
                }
                locale={locale}
                isDemo={snapshot.mode.demo}
              />
            </div>

            {selectedNode && (
              <div className="relative min-h-[420px] lg:col-span-6 lg:min-h-0">
                {drawInspector()}
                <button
                  type="button"
                  onClick={() => setSelectedNodeId(null)}
                  aria-label={t.homeClosePanel}
                  title={t.homeClosePanel}
                  className="motion-surface absolute top-3 right-5 z-10 rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </div>
            )}
          </>
        )}
      </main>

      {/* Floats, so that the page does not move under the pointer. */}
      {saveToast && (
        <div
          role="status"
          className={`motion-toast fixed inset-x-4 bottom-6 z-[60] mx-auto flex w-fit max-w-xl items-center justify-between gap-3 rounded-xl border bg-[var(--pl-surface-elevated)] px-4 py-2.5 shadow-[var(--pl-shadow-modal)] ${
            saveToast.kind === "success"
              ? "border-[var(--pl-badge-success-border)] text-[var(--pl-badge-success-text)]"
              : saveToast.kind === "info"
                ? "border-[var(--pl-badge-warn-border)] text-[var(--pl-badge-warn-text)]"
                : "border-[var(--pl-badge-danger-border)] text-[var(--pl-badge-danger-text)]"
          }`}
        >
          <div className="caption-4 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5">
              {saveToast.kind === "success" ? (
                <CheckIcon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertTriangleIcon className="h-3.5 w-3.5 shrink-0" />
              )}
              {saveToast.text}
            </span>
            {saveToast.showCopyAction && (
              <button
                type="button"
                onClick={() => void handleCopyFeedback()}
                className="motion-surface caption-3 inline-flex items-center gap-1 rounded-full border border-[var(--pl-badge-success-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-0.5 text-[var(--pl-badge-success-text)] hover:border-[var(--pl-badge-success-dot)] active:scale-[0.98]"
              >
                <CopyIcon className="h-3 w-3" />
                {copyLabel}
              </button>
            )}
            {saveToast.showDispatchAction && !snapshot.mode.demo && !snapshot.mode.readonly && (
              <button
                type="button"
                onClick={() => void handleQuickDispatchFeedback()}
                className="motion-surface caption-3 inline-flex items-center gap-1 rounded-full border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-2.5 py-0.5 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98]"
              >
                {t.dispatchFeedbackBtn}
              </button>
            )}
          </div>
          <button
            type="button"
            aria-label={t.dismissNotification}
            onClick={() => setSaveToast(null)}
            className="motion-surface rounded-lg p-1 hover:bg-[var(--pl-surface-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            <XIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* First-Run verifyCmd Confirmation Modal */}
      {pendingVerifyNode && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="verify-modal-title"
          onClick={() => setPendingVerifyNode(null)}
        >
          <div
            className="motion-modal w-full max-w-lg rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="verify-modal-title"
                  className="title-3 font-semibold text-[var(--pl-text-primary)]"
                >
                  {t.verifyModalTitle}
                </h2>
                <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">
                  {fill(t.verifyModalDesc, { title: pendingVerifyNode.title })}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.verifyModalCloseLabel}
                onClick={() => setPendingVerifyNode(null)}
                className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 rounded-xl border border-[var(--pl-terminal-border)] bg-[var(--pl-terminal-bg)] p-4">
              <div className="caption-3 mb-1.5 uppercase tracking-wider text-[#A3A3A0]">
                {t.verifyModalExactCmd}
              </div>
              <pre className="workbench-scroll overflow-x-auto font-mono text-xs font-medium text-[#F5F5F5] whitespace-pre-wrap break-all">
                {pendingVerifyNode.verifyCmd}
              </pre>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingVerifyNode(null)}
                className="motion-surface button-xsm rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-2 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                {t.cancel}
              </button>
              <button
                type="button"
                onClick={handleConfirmVerify}
                className="motion-surface button-xsm inline-flex items-center gap-1.5 rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
              >
                <PlayIcon className="h-3.5 w-3.5" />
                {t.runCommand}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Scope Drift Diff Preview Modal */}
      {driftModalFile !== null && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drift-diff-title"
          onClick={() => setDriftModalFile(null)}
        >
          <div
            className="motion-modal flex max-h-[85vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--pl-border)] px-6 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] text-[var(--pl-badge-warn-text)]">
                  <FileCodeIcon className="h-4 w-4" />
                </span>
                <h2
                  id="drift-diff-title"
                  className="title-4 truncate font-mono font-semibold text-[var(--pl-text-primary)]"
                >
                  {driftModalFile}
                </h2>
                <span className="caption-3 shrink-0 rounded-full border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-2 py-0.5 text-[var(--pl-badge-warn-text)]">
                  {t.scopeDriftModalTitle}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {canMutateScope && canMoveBase(snapshot.git) && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleRebaseScope();
                      setDriftModalFile(null);
                    }}
                    className="motion-surface caption-3 rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface)] px-3 py-1.5 text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)] hover:text-[var(--pl-text-primary)] active:scale-[0.98]"
                  >
                    {t.scopeRebaseBtn}
                  </button>
                )}
                <button
                  type="button"
                  aria-label={t.driftModalCloseLabel}
                  onClick={() => setDriftModalFile(null)}
                  className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </div>
            </div>
            {snapshot.scopeDriftFiles.length > 1 && (
              <div className="workbench-scroll flex items-center gap-1.5 overflow-x-auto border-b border-[var(--pl-border)] bg-[var(--pl-surface)] px-6 py-2.5">
                <span className="caption-4 shrink-0 text-[var(--pl-text-faint)]">
                  {t.scopeDriftAllFilesLabel}:
                </span>
                {snapshot.scopeDriftFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => setDriftModalFile(f.path)}
                    className={`motion-surface caption-4 shrink-0 rounded-full border px-2.5 py-0.5 font-mono ${
                      f.path === driftModalFile
                        ? "border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] text-[var(--pl-cta-text)]"
                        : "border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] text-[var(--pl-text-secondary)] hover:border-[var(--pl-border-strong)]"
                    }`}
                  >
                    {f.path}
                  </button>
                ))}
              </div>
            )}

            <div className="workbench-scroll min-h-0 flex-1 overflow-auto">
              {driftDiffState.loading ? (
                <div className="caption-5 px-6 py-10 text-center text-[var(--pl-text-muted)]">
                  {t.scopeDriftExplainLoading}
                </div>
              ) : driftDiffState.error ? (
                <div className="caption-4 bg-[var(--pl-badge-danger-bg)] px-6 py-4 text-[var(--pl-badge-danger-text)]">
                  {t.couldNotLoadDiffPrefix} {driftDiffState.error}
                </div>
              ) : (
                <div className="divide-y divide-[var(--pl-border)]">
                  {driftDiffState.explanation && (
                    <div className="space-y-3 bg-[var(--pl-surface)] px-6 py-4">
                      {/* Causal Attribution + File-level Rationale */}
                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3.5">
                          <div className="caption-4 mb-1 font-medium text-[var(--pl-text-faint)]">
                            {t.scopeDriftCausedByLabel}
                          </div>
                          <p className="caption-2 text-[var(--pl-text-primary)]">
                            {driftDiffState.explanation.causedBySummary}
                          </p>
                          {driftDiffState.explanation.commits.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap gap-1.5">
                              {driftDiffState.explanation.commits.map((c) => (
                                <span
                                  key={c.sha}
                                  title={c.subject}
                                  className="caption-5 inline-flex items-center gap-1 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0.5 font-mono text-[var(--pl-text-secondary)]"
                                >
                                  {c.shortSha}
                                </span>
                              ))}
                            </div>
                          )}
                          {driftDiffState.explanation.relatedNodes.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1.5">
                              {driftDiffState.explanation.relatedNodes.map((rn) => (
                                <button
                                  key={rn.nodeId}
                                  type="button"
                                  onClick={() => {
                                    setSelectedNodeId(rn.nodeId);
                                    setDriftModalFile(null);
                                  }}
                                  className="motion-surface caption-5 rounded-full border border-[var(--pl-badge-info-border)] bg-[var(--pl-badge-info-bg)] px-2 py-0.5 text-[var(--pl-badge-info-text)] hover:border-[var(--pl-badge-info-dot)]"
                                >
                                  {rn.title} · {rn.relation}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        <div className="rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] p-3.5">
                          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                            <span className="caption-4 font-medium text-[var(--pl-text-faint)]">
                              {t.scopeDriftReasonLabel}
                            </span>
                            <span className="caption-5 rounded-full border border-[var(--pl-border)] bg-[var(--pl-surface)] px-2 py-0 text-[var(--pl-text-secondary)]">
                              {driftDiffState.explanation.fileRole}
                            </span>
                          </div>
                          <p className="caption-2 text-[var(--pl-text-primary)]">
                            {driftDiffState.explanation.reasonSummary}
                          </p>
                          {driftDiffState.explanation.changeHighlights.length > 0 && (
                            <ul className="mt-2 space-y-1">
                              {driftDiffState.explanation.changeHighlights.map((hl, idx) => (
                                <li
                                  key={idx}
                                  className="caption-5 flex items-start gap-1.5 text-[var(--pl-text-secondary)]"
                                >
                                  <span className="mt-1.5 inline-block h-1 w-1 shrink-0 rounded-full bg-[var(--pl-text-faint)]" />
                                  <span className="break-words">{hl}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                          {driftDiffState.explanation.referencedBy.length > 0 && (
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              <span className="caption-5 text-[var(--pl-text-faint)]">
                                {t.scopeDriftReferencedByLabel}:
                              </span>
                              {driftDiffState.explanation.referencedBy.map((ref) => (
                                <span
                                  key={ref.fromFile}
                                  className="caption-5 rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 font-mono text-[var(--pl-text-secondary)]"
                                >
                                  {ref.fromFile}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Smart Triage Assignment Bar */}
                      {canMutateScope && snapshot.nodes.length > 0 && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--pl-badge-warn-border)] bg-[var(--pl-badge-warn-bg)] px-3.5 py-2.5">
                          <div className="caption-5 min-w-0 flex-1 text-[var(--pl-badge-warn-text)]">
                            {driftDiffState.explanation.suggestedReason ? (
                              <span>
                                <span className="font-semibold">
                                  {t.scopeDriftSuggestedNodeLabel}：
                                </span>
                                {driftDiffState.explanation.suggestedReason}
                              </span>
                            ) : (
                              <span>{t.scopeDriftTargetNodeLabel}</span>
                            )}
                          </div>
                          <div className="flex shrink-0 flex-wrap items-center gap-2">
                            <select
                              value={driftTargetNodeId}
                              onChange={(e) => setDriftTargetNodeId(e.target.value)}
                              aria-label={t.scopeDriftTargetNodeLabel}
                              className="caption-4 rounded-lg border border-[var(--pl-badge-warn-border)] bg-[var(--pl-surface-elevated)] px-2.5 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
                            >
                              {snapshot.nodes.map((n) => (
                                <option key={n.id} value={n.id}>
                                  {getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale)}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={!driftTargetNodeId}
                              onClick={() => {
                                void handleAcceptScopeFile(driftModalFile, driftTargetNodeId);
                                setDriftModalFile(null);
                              }}
                              className="motion-surface caption-3 rounded-lg border border-[var(--pl-badge-warn-dot)] bg-[var(--pl-surface-elevated)] px-3 py-1.5 text-[var(--pl-badge-warn-text)] hover:bg-[var(--pl-surface-hover)] active:scale-[0.98] disabled:opacity-50"
                            >
                              {t.scopeDriftAcceptTargetBtn}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div>
                    <button
                      type="button"
                      onClick={() => setDriftRawDiffOpen((v) => !v)}
                      className="motion-surface caption-4 flex w-full items-center justify-between bg-[var(--pl-surface-elevated)] px-6 py-2.5 text-[var(--pl-text-secondary)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)]"
                    >
                      <span>
                        {driftRawDiffOpen ? t.scopeDriftHideRawDiffBtn : t.scopeDriftShowRawDiffBtn}
                      </span>
                      <span className="font-mono text-[var(--pl-text-muted)] tabular-nums">
                        +{driftDiffState.explanation?.additions ?? 0} / -
                        {driftDiffState.explanation?.deletions ?? 0}
                      </span>
                    </button>
                    {driftRawDiffOpen && (
                      <UnifiedDiffView
                        diff={driftDiffState.diff}
                        maxHeightClass="max-h-[48vh]"
                        locale={locale}
                      />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Clipboard Fallback Modal */}
      {copyFallbackText !== null && (
        <div
          className="motion-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--pl-backdrop)] p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="copy-fallback-title"
          onClick={() => setCopyFallbackText(null)}
        >
          <div
            className="motion-modal w-full max-w-2xl rounded-2xl border border-[var(--pl-border-strong)] bg-[var(--pl-surface-elevated)] p-6 shadow-[var(--pl-shadow-modal)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2
                  id="copy-fallback-title"
                  className="title-3 font-semibold text-[var(--pl-text-primary)]"
                >
                  {t.copyModalTitle}
                </h2>
                <p className="caption-5 mt-1 text-[var(--pl-text-muted)]">
                  {t.copyModalDescPrefix}
                  <kbd className="rounded-md border border-[var(--pl-border)] bg-[var(--pl-surface)] px-1.5 py-0.5 text-[var(--pl-text-primary)]">
                    Cmd/Ctrl+C
                  </kbd>
                  {t.copyModalDescSuffix}
                </p>
              </div>
              <button
                type="button"
                aria-label={t.copyModalCloseLabel}
                onClick={() => setCopyFallbackText(null)}
                className="motion-surface rounded-lg p-1.5 text-[var(--pl-text-muted)] hover:bg-[var(--pl-surface-hover)] hover:text-[var(--pl-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
              >
                <XIcon className="h-4 w-4" />
              </button>
            </div>
            <textarea
              ref={fallbackTextareaRef}
              readOnly
              rows={12}
              value={copyFallbackText}
              className="workbench-scroll mt-4 w-full rounded-xl border border-[var(--pl-border)] bg-[var(--pl-surface-inset)] p-3 font-mono text-xs leading-relaxed text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none"
            />
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setCopyFallbackText(null)}
                className="motion-surface button-xsm rounded-lg border border-[var(--pl-cta-border)] bg-[var(--pl-cta-bg)] px-3 py-2 text-[var(--pl-cta-text)] hover:bg-[var(--pl-cta-hover)] active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)] focus-visible:ring-offset-2"
              >
                {t.done}
              </button>
            </div>
          </div>
        </div>
      )}

      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        nodes={snapshot.nodes}
        effectiveStates={effective.states}
        fleet={fleet}
        activeWorkspaceId={activeWorkspaceId}
        viewMode={view}
        theme={theme}
        locale={locale}
        isDemo={snapshot.mode.demo}
        canMutate={!snapshot.mode.demo && !snapshot.mode.readonly}
        onSelectNode={showNode}
        onSelectWorkspace={handleSelectWorkspace}
        onChangeViewMode={setViewMode}
        onToggleTheme={handleToggleTheme}
        onToggleLocale={() => handleChangeLocale(locale === "zh" ? "en" : "zh")}
        onOpenNewRequest={
          !snapshot.mode.demo && !snapshot.mode.readonly
            ? () => {
                void readFleet();
                setNewReqModalOpen(true);
              }
            : undefined
        }
        onOpenDelivery={() => setDeliveryModalOpen(true)}
        onCopyPrompt={() => void handleCopyFeedback()}
        copyLabel={copyLabel}
        onJumpNextAttention={attentionNodes.length > 0 ? handleJumpToNextAttention : undefined}
      />

      <NewRequirementModal
        open={newReqModalOpen}
        onClose={() => setNewReqModalOpen(false)}
        fleet={fleet}
        onFleetLoaded={setFleet}
        hostWorkspaceId={ownId}
        defaultWorkspaceId={activeWorkspaceId}
        currentNodes={snapshot.nodes.map((n) => ({
          id: n.id,
          title: getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale),
          summary: n.summary,
          expectedFiles: n.expectedFiles,
        }))}
        onSubmitted={({ request, deliveredToWaiters, runnerKind, workspaceId }) => {
          const outcome = describeDispatch(
            t,
            requestOutcome(request, runnerKind, deliveredToWaiters),
          );
          if (!workspaceId || workspaceId === activeWorkspaceId) {
            pendingSelectNodeIdRef.current = request.id;
          }
          showToast(outcome.kind, `${request.title}${t.newRequestSaved}${outcome.text}`);
          refresh();
        }}
        locale={locale}
      />

      <LaunchProjectModal
        open={launchModalOpen}
        onClose={() => setLaunchModalOpen(false)}
        onProjectReady={({ workspaceId: newWsId, label }) => {
          showToast("success", `${t.launchToastReady} ${label}`);
          void readFleet().then(() => {
            selectWorkspaceRef.current(newWsId);
          });
        }}
        locale={locale}
      />

      <DeliveryModal
        open={deliveryModalOpen}
        onClose={() => setDeliveryModalOpen(false)}
        apiBase={apiBase}
        mode={snapshot.mode}
        locale={locale}
        onCopyText={copyTextToClipboard}
        onRefreshState={refresh}
        onToast={showToast}
      />

      {leave.asking && <UnsavedPrompt t={t} onKeep={leave.keep} onDiscard={leave.discard} />}

      <ContextModal
        open={contextModalOpen}
        onClose={() => setContextModalOpen(false)}
        apiBase={apiBase}
        mode={snapshot.mode}
        locale={locale}
        nodes={snapshot.nodes.map((n) => ({
          id: n.id,
          title: getDemoNodeTitle(n.id, n.title, snapshot.mode.demo, locale),
        }))}
        refreshKey={snapshot}
        onSelectNode={showNode}
        onCopyText={copyTextToClipboard}
        onRefreshState={refresh}
        onToast={showToast}
      />
    </div>
  );
};
