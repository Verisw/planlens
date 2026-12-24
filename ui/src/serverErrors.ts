import type { Messages } from "./i18n";
import type { DeliveryFileChange, ReviewConflict } from "./types";

/** What the server says about something it did not do. */
export interface ServerError {
  /** For the page, which has its own words for it. */
  code?: string;
  /** What it is about: a folder, a name, or the reason somebody else gave. */
  detail?: string;
  file?: string;
  line?: number;
  /** What somebody else has changed since the owner began to write. */
  conflicts?: ReviewConflict[];
  /** What speaks against a delivery that is not finished. */
  doubts?: string[];
  /** All that a commit would take by now, when that is more than the owner has seen. */
  files?: DeliveryFileChange[];
  /** In English, for whoever calls without a page. */
  error?: string;
}

const PLAN_FILE = ".planlens/blueprint.json";

const TEXTS: Record<string, keyof Messages> = {
  OFFLINE: "offline",
  OTHER_PROJECT: "errOtherProject",
  BAD_FOLDER_NAME: "errBadFolderName",
  FOLDER_EXISTS: "errFolderExists",
  FOLDER_MISSING: "errFolderMissing",
  SERVICE_NOT_STARTED: "errServiceNotStarted",
  NO_ANSWER: "errNoAnswer",
  PROJECT_NOT_RUNNING: "errProjectNotRunning",
  ORCA_FAILED: "errOrcaFailed",
  NOTHING_TO_SEAL: "errNothingToSeal",
  PLAN_IN_WORK: "errPlanInWork",
  COMMIT_FAILED: "errCommitFailed",
  NOTHING_TO_COMMIT: "errNothingToCommit",
  RUNNER_UNAVAILABLE: "errRunnerUnavailable",
  BAD_MODEL: "errBadModel",
  CHECK_TOO_SLOW: "errCheckTooSlow",
  STATE_FAILED: "errStateFailed",
};

export function describeServerError(
  t: Messages,
  body: ServerError | null,
  status?: number,
): string {
  const { code = "", detail = "", file = "", line, error } = body ?? {};
  if (code === "FILE_UNREADABLE") {
    const text = line ? t.errFileLine : t.errFileContent;
    return text
      .replace("{file}", () => (file === PLAN_FILE ? `${t.planFile} ${file}` : file))
      .replace("{line}", String(line))
      .replace("{detail}", () => detail);
  }
  const key = TEXTS[code];
  if (key) return t[key].replace("{detail}", () => detail);
  // A service that is older than this page does not know the route.
  if (error === "Unsupported proxy path" || error === "Not found") return t.contextStaleServerError;
  return error ?? `HTTP ${status}`;
}
