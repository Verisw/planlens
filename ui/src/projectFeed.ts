import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "./i18n";
import { oneAtATime } from "./oneAtATime";
import { addressOf, ask, nameNewOwner, nameOwnProject, projectAt, ServiceError } from "./service";
import type { ActivityEvent, LiveServerState, WorkbenchSnapshot } from "./types";

/** How soon to look again while something is wrong. */
const RETRY_MS = 3_000;
/** How often a page nobody sees looks. A browser opens six connections to one address: it keeps none. */
const LOOK_MS = 30_000;
/** A service that is well sends a sign every 20 seconds. After this long without one it is asked. */
const SILENT_MS = 50_000;
/** By then a check that runs by itself was stopped, although nobody said so. */
const CHECK_LIMIT_MS = 10 * 60_000;

/** Why the page cannot tell how things are now. */
export interface Trouble {
  error: ServiceError;
  /** Until when what it shows was how things are. */
  since: number;
}

/** What the page knows about the project it shows. */
export interface FeedView {
  /** Null until the first answer. */
  snapshot: WorkbenchSnapshot | null;
  trouble: Trouble | null;
  /** Whether changes arrive by themselves. */
  isLive: boolean;
  /** How many terminals wait for the owner. */
  waiting: number;
  /** What is being checked without anybody having asked for it. */
  checking?: string;
}

const NOTHING_YET: FeedView = { snapshot: null, trouble: null, isLive: false, waiting: 0 };

export interface Feed {
  /** Null when there was no answer, or when the page shows another project by then. */
  read: () => Promise<WorkbenchSnapshot | null>;
  /** For a change whose answer holds a state: call it before, and give the state to what it returns. */
  expect: () => (next: WorkbenchSnapshot) => boolean;
  update: (now: { locale: Locale; isSeen: boolean }) => void;
  close: () => void;
}

interface FeedOptions {
  apiBase: string;
  locale: Locale;
  isSeen: boolean;
  onChange: (view: FeedView) => void;
  /** Right before a new state is shown, for what has to change together with it. */
  onState: (next: WorkbenchSnapshot) => void;
  onActivity: (event: ActivityEvent) => void;
  /** What a check prints while it runs. */
  onOutput: (nodeId: string, text: string) => void;
}

const isCheck = ({ kind }: ActivityEvent): boolean =>
  kind === "verify_start" || kind === "verify_done";
const nameChecking = (last?: ActivityEvent): string | undefined =>
  last?.kind === "verify_start" && last.isAuto && Date.now() - Date.parse(last.ts) < CHECK_LIMIT_MS
    ? last.message
    : undefined;

/** Follows one project. Every new state of it comes in here, and nowhere else. */
export function openFeed(options: FeedOptions): Feed {
  const { apiBase, onChange, onState, onActivity, onOutput } = options;
  let { locale, isSeen } = options;
  let view = NOTHING_YET;
  let events: EventSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Questions are numbered, so that a late answer to an old one is recognised. */
  let [asked, shown] = [0, 0];
  /** Until when what it shows is certain: the last answer, or the last sign while it is connected. */
  let sureAt = Date.now();
  let lastCheck: ActivityEvent | undefined;
  const closing = new AbortController();
  const isClosed = () => closing.signal.aborted;

  const show = (change: Partial<FeedView>): void => {
    view = { ...view, ...change };
    onChange(view);
  };

  const factsOf = ({ terminalWaiterCount, recentActivity }: LiveServerState) => {
    lastCheck = recentActivity.find(isCheck);
    return { waiting: terminalWaiterCount, checking: nameChecking(lastCheck) };
  };

  const expect = () => {
    asked += 1;
    const number = asked;
    return (next: WorkbenchSnapshot): boolean => {
      if (isClosed() || number < shown) return false;
      shown = number;
      sureAt = Date.now();
      // While connected we are told at once, so what a state remembers of it is older.
      const facts = next.live && !view.isLive ? factsOf(next.live) : {};
      onState(next);
      show({ snapshot: next, trouble: null, ...facts });
      return true;
    };
  };

  const read = oneAtATime(async () => {
    if (isClosed()) return null;
    const take = expect();
    try {
      const next = await ask<WorkbenchSnapshot>(
        { apiBase, locale },
        "/api/state",
        undefined,
        closing.signal,
      );
      // By now something that is not PlanLens can have the address.
      if (!next.nodes) throw new ServiceError(locale, { code: "OFFLINE" });
      const { id, name = id } = next.workspace ?? {};
      if (projectAt(apiBase) === undefined) nameOwnProject(id);
      const isMoved = id !== undefined && id !== projectAt(apiBase);
      if (apiBase === "") nameNewOwner(isMoved ? name : undefined);
      if (isMoved) throw new ServiceError(locale, { code: "OTHER_PROJECT", detail: name });
      take(next);
    } catch (error: unknown) {
      if (isClosed()) return null;
      const since = view.trouble?.since ?? sureAt;
      show({ trouble: { error: error as ServiceError, since } });
      return null;
    } finally {
      schedule();
    }
    return isClosed() ? null : view.snapshot;
  });

  const disconnect = (): void => {
    events?.close();
    events = undefined;
    if (view.isLive) show({ isLive: false });
  };

  const connect = (): void => {
    if (events) return;
    events = new EventSource(addressOf({ apiBase, locale }, "/api/events"));
    events.onopen = () => {
      sureAt = Date.now();
      show({ isLive: true });
      schedule();
    };
    // The browser gives up on some errors for good, so asking again is up to us.
    events.onerror = () => {
      disconnect();
      schedule();
    };
    const on = <T>(name: string, handle: (told: T) => void) =>
      events?.addEventListener(name, (event) => {
        sureAt = Date.now();
        handle(JSON.parse((event as MessageEvent<string>).data) as T);
        if (isTold()) schedule();
      });
    on<LiveServerState>("connected", (live) => show(factsOf(live)));
    on<LiveServerState>("waiter-status", (live) => show({ waiting: live.terminalWaiterCount }));
    on<ActivityEvent>("activity", (event) => {
      if (isCheck(event)) lastCheck = event;
      if (isCheck(event)) show({ checking: nameChecking(event) });
      onActivity(event);
    });
    on("heartbeat", () => {
      const isOver = view.checking && !nameChecking(lastCheck);
      // Shown again either way: how long ago something was grows without any news.
      show(isOver ? { checking: undefined } : {});
    });
    on<{ nodeId: string; chunk: string }>("verify-chunk", (told) =>
      onOutput(told.nodeId, told.chunk),
    );
    for (const name of ["update", "review-submitted"]) on(name, () => void read());
  };

  const look = (): void => {
    if (isSeen) connect();
    void read();
  };

  /** Whether it hears of changes by itself. */
  const isTold = (): boolean => view.isLive && view.trouble === null;

  function schedule(): void {
    clearTimeout(timer);
    if (isClosed()) return;
    timer = setTimeout(look, !isSeen ? LOOK_MS : isTold() ? SILENT_MS : RETRY_MS);
  }

  look();
  return {
    read,
    expect,
    update: (now) => {
      const isTurned = now.isSeen !== isSeen;
      const isOtherLanguage = now.locale !== locale;
      ({ locale, isSeen } = now);
      if (isTurned && !isSeen) {
        disconnect();
        schedule();
      } else if (isTurned || isOtherLanguage) look();
    },
    close: () => {
      closing.abort();
      clearTimeout(timer);
      events?.close();
    },
  };
}

/** Whether this tab is in front of somebody. */
export function useIsSeen(): boolean {
  const [isSeen, setIsSeen] = useState(!document.hidden);
  useEffect(() => {
    const note = () => setIsSeen(!document.hidden);
    document.addEventListener("visibilitychange", note);
    return () => document.removeEventListener("visibilitychange", note);
  }, []);
  return isSeen;
}

/** The feed of the project at `apiBase`, from its beginning whenever that changes. */
export function useProjectFeed(options: Omit<FeedOptions, "onChange">) {
  const { apiBase, locale, isSeen } = options;
  const latest = useRef(options);
  latest.current = options;
  const feed = useRef<Feed | null>(null);
  const [known, setKnown] = useState({ apiBase, view: NOTHING_YET });
  const [round, setRound] = useState(0);

  useEffect(() => {
    setKnown({ apiBase, view: NOTHING_YET });
    const opened = openFeed({
      ...latest.current,
      apiBase,
      onChange: (view) => setKnown({ apiBase, view }),
      onState: (next) => latest.current.onState(next),
      onActivity: (event) => latest.current.onActivity(event),
      onOutput: (nodeId, text) => latest.current.onOutput(nodeId, text),
    });
    feed.current = opened;
    return () => opened.close();
  }, [apiBase, round]);
  useEffect(() => feed.current?.update({ locale, isSeen }), [locale, isSeen]);

  return {
    ...(known.apiBase === apiBase ? known.view : NOTHING_YET),
    read: useCallback(async () => (await feed.current?.read()) ?? null, []),
    expect: useCallback(() => feed.current?.expect() ?? (() => false), []),
    restart: useCallback(() => setRound((count) => count + 1), []),
  };
}
