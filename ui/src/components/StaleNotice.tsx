import { describeAgo } from "../home";
import { type Locale, MESSAGES, type Messages } from "../i18n";
import type { Trouble } from "../projectFeed";

/** What has to happen before the page can go on. */
export function hintFor(t: Messages, { error }: Trouble): string {
  switch (error.answer.code) {
    case "OFFLINE":
      return t.staleStart;
    case "FILE_UNREADABLE":
      return t.staleRepair;
    default:
      return t.staleWait;
  }
}

/** Chinese sentences follow each other without a space. */
const gapAfter = (text: string): string => (text.endsWith("。") ? "" : " ");

const isMoved = ({ error }: Trouble): boolean => error.answer.code === "OTHER_PROJECT";

/** Whether it concerns everything this address shows, and not one project alone. */
export const isAboutAddress = (trouble: Trouble): boolean =>
  isMoved(trouble) || trouble.error.answer.code === "OFFLINE";

/** Why the page cannot tell how things are now, and how old is what it shows instead. */
export function StaleNotice({ trouble, locale }: { trouble: Trouble; locale: Locale }) {
  const t = MESSAGES[locale];
  const { error, since } = trouble;
  const ago = describeAgo(t, new Date(since).toISOString(), locale);
  const shown = isMoved(trouble)
    ? t.staleOther
    : t.staleShown + gapAfter(t.staleShown) + hintFor(t, trouble);
  return (
    <p className="caption-4 border-t border-[var(--pl-badge-danger-border)] bg-[var(--pl-badge-danger-bg)] px-4 py-2 break-words text-[var(--pl-badge-danger-text)]">
      <span role="alert">{error.message}</span>
      {gapAfter(error.message) + shown.replace("{ago}", ago)}
      {isMoved(trouble) && (
        <>
          {locale === "en" && " "}
          <button
            type="button"
            // The browser asks first when something is not saved.
            onClick={() => window.location.reload()}
            className="underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--pl-ring-focus)]"
          >
            {t.staleOpenOther.replace("{name}", () => error.answer.detail ?? "")}
          </button>
        </>
      )}
    </p>
  );
}
