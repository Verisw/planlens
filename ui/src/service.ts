import { type Locale, MESSAGES } from "./i18n";
import { describeServerError, type ServerError } from "./serverErrors";

/** After this long a service that took the question does not answer. What changes something may. */
const READ_LIMIT_MS = 30_000;
const PROXY = "/api/fleet/proxy/";

/** Why the service did not do something, in words that can be shown as they are. */
export class ServiceError extends Error {
  readonly answer: ServerError;
  constructor(locale: Locale, answer: ServerError, status?: number) {
    super(describeServerError(MESSAGES[locale], answer, status));
    this.answer = answer;
  }
}

/** The project this address belonged to when the page began to show it. */
let ownProject: string | undefined;
/** Who has it by now, when that is another one. A service of an older version would not refuse. */
let newOwner: string | undefined;
export const nameOwnProject = (id: string | undefined): void => {
  ownProject = id;
  newOwner = undefined;
};
export const nameNewOwner = (name: string | undefined): void => {
  newOwner = name;
};

/** Where to ask about another project than the one this address belongs to. */
export const baseOf = (projectId: string): string => `${PROXY}${encodeURIComponent(projectId)}`;
export const projectAt = (apiBase: string): string | undefined =>
  apiBase === "" ? ownProject : decodeURIComponent(apiBase.slice(PROXY.length));

export interface Target {
  /** Left out for what is about no project, such as the list of all. */
  apiBase?: string;
  locale: Locale;
}

/** Names the project it is about: the address can belong to another one by now, which refuses. */
export function addressOf({ apiBase, locale }: Target, route: string): string {
  const query = new URLSearchParams({ lang: locale });
  const project = apiBase === undefined ? undefined : projectAt(apiBase);
  if (project) query.set("project", project);
  return `${apiBase ?? ""}${route}${route.includes("?") ? "&" : "?"}${query}`;
}

/** Asks the service for something, or tells it to do what `body` says. Throws a `ServiceError`. */
export async function ask<T>(
  target: Target,
  route: string,
  body?: object,
  signal?: AbortSignal,
): Promise<T> {
  const { locale } = target;
  if (body && target.apiBase === "" && newOwner !== undefined) {
    throw new ServiceError(locale, { code: "OTHER_PROJECT", detail: newOwner });
  }
  const stop = new AbortController();
  const giveUp = () => stop.abort();
  const limit = body ? undefined : setTimeout(giveUp, READ_LIMIT_MS);
  signal?.addEventListener("abort", giveUp);
  try {
    const res = await fetch(addressOf(target, route), {
      cache: "no-store",
      signal: stop.signal,
      ...(body
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : {}),
    });
    if (res.ok) return (await res.json()) as T;
    const answer = (await res.json().catch(() => null)) as ServerError | null;
    throw new ServiceError(locale, answer ?? {}, res.status);
  } catch (err: unknown) {
    if (err instanceof ServiceError) throw err;
    // Nobody is there, or something that is not PlanLens.
    const isSilent = stop.signal.aborted;
    const silent = { code: "NO_ANSWER", detail: MESSAGES[locale].ownService };
    throw new ServiceError(locale, isSilent ? silent : { code: "OFFLINE" });
  } finally {
    clearTimeout(limit);
    signal?.removeEventListener("abort", giveUp);
  }
}

export const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : `${err}`);
