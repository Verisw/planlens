import type React from "react";
import { useEffect, useState } from "react";
import { describeDispatch, requestOutcome } from "../dispatchOutcome";
import { type Locale, MESSAGES } from "../i18n";
import { presetRunner, rememberRunner } from "../runners";
import { ask, reasonOf } from "../service";
import {
  type DispatchOutcome,
  loadPreferredRunnerModel,
  type RequirementRequest,
  type RunnerInfo,
  type RunnersResponse,
  savePreferredRunnerModel,
} from "../types";
import { MAIN_BUTTON, SMALL_BUTTON } from "./JournalPanel";
import { nameRunner, RunnerNote } from "./RunnerNote";

const SELECT =
  "caption-4 max-w-full rounded-lg border border-[var(--pl-border)] bg-[var(--pl-surface-elevated)] px-2 py-1.5 text-[var(--pl-text-primary)] focus:border-[var(--pl-ring-focus)] focus:outline-none";

interface PlanProps {
  apiBase: string;
  locale: Locale;
  onSent: (outcome: DispatchOutcome) => void;
}

/** Has an AI read the project and map what it already does. */
export const PlanOffer: React.FC<
  PlanProps & {
    isPlanning: boolean;
    /** There is a map already. */
    isAgain: boolean;
    /** It is behind the code. */
    isBehind?: boolean;
  }
> = ({ isPlanning, isAgain, isBehind = false, ...props }) => {
  const t = MESSAGES[props.locale];
  const [isOpen, setIsOpen] = useState(false);
  const label = isBehind ? t.gapBtn : isAgain ? t.planAgainBtn : t.planOfferBtn;
  return (
    <div className="space-y-2">
      {isOpen && !isPlanning ? (
        <PlanForm {...props} onClose={() => setIsOpen(false)} />
      ) : (
        <button
          type="button"
          className={SMALL_BUTTON}
          disabled={isPlanning}
          onClick={() => setIsOpen(true)}
        >
          {isPlanning ? t.planOfferBusy : label}
        </button>
      )}
      {!isAgain && (
        <p className="caption-5 max-w-xl text-[var(--pl-text-muted)]">{t.planOfferNote}</p>
      )}
    </div>
  );
};

/** Which AI is to do it. */
export const PlanForm: React.FC<PlanProps & { onClose: () => void }> = ({
  apiBase,
  locale,
  onSent,
  onClose,
}) => {
  const t = MESSAGES[locale];
  const [runners, setRunners] = useState<RunnerInfo[]>([]);
  const [leftOut, setLeftOut] = useState<string[]>([]);
  const [runnerId, setRunnerId] = useState("");
  const [model, setModel] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isGone = false;
    ask<RunnersResponse>({ apiBase, locale }, "/api/runners")
      .then(({ runners: found = [], leftOut: left = [] }) => {
        if (isGone) return;
        setRunners(found.filter(({ available }) => available));
        setLeftOut(left);
        setRunnerId((id) => id || (presetRunner(found)?.id ?? ""));
      })
      .catch((err: unknown) => {
        if (!isGone) setError(reasonOf(err));
      });
    return () => {
      isGone = true;
    };
  }, [apiBase, locale]);

  const runner = runners.find(({ id }) => id === runnerId);
  const models = (runner?.supportsModelSelection && runner.models) || [];
  useEffect(() => setModel(runnerId ? loadPreferredRunnerModel(runnerId) : ""), [runnerId]);

  const send = async () => {
    if (!runner) return;
    setIsSending(true);
    setError(null);
    const chosenModel = models.length > 0 ? model : "";
    try {
      const { request, deliveredToWaiters } = await ask<{
        request: RequirementRequest;
        deliveredToWaiters: number;
      }>({ apiBase, locale }, "/api/blueprint/synthesize", {
        runnerId,
        ...(chosenModel ? { model: chosenModel } : {}),
        locale,
      });
      rememberRunner(runner);
      const outcome = requestOutcome(request, runner.kind, deliveredToWaiters);
      if (outcome.status === "failed") setError(describeDispatch(t, outcome).text);
      else onClose();
      onSent(outcome);
    } catch (err: unknown) {
      setError(reasonOf(err));
    } finally {
      setIsSending(false);
    }
  };

  if (runners.length === 0 && !error) {
    return (
      <p role="status" className="caption-5 text-[var(--pl-text-muted)]">
        {t.planLooking}
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <select
          value={runnerId}
          onChange={(e) => setRunnerId(e.target.value)}
          aria-label={t.newRequestRunnerLabel}
          className={SELECT}
        >
          {runners.map((item) => (
            <option key={item.id} value={item.id}>
              {nameRunner(t, item)}
            </option>
          ))}
        </select>
        {models.length > 0 && (
          <select
            value={model}
            onChange={(e) => {
              setModel(e.target.value);
              savePreferredRunnerModel(runnerId, e.target.value);
            }}
            aria-label={t.runnerModelLabel}
            className={SELECT}
          >
            <option value="">{t.runnerModelDefaultOption}</option>
            {models.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
            {model && !models.some(({ id }) => id === model) && (
              <option value={model}>{model}</option>
            )}
          </select>
        )}
        <button
          type="button"
          className={MAIN_BUTTON}
          disabled={isSending || !runner}
          onClick={() => void send()}
        >
          {isSending ? t.dispatchSubmittingBtn : t.dispatchSubmitBtn}
        </button>
        <button type="button" className={SMALL_BUTTON} onClick={onClose}>
          {t.cancel}
        </button>
      </div>
      <RunnerNote runner={runner} model={model} leftOut={leftOut} t={t} />
      {error && (
        <p
          role="alert"
          className="caption-4 whitespace-pre-line text-[var(--pl-badge-danger-text)]"
        >
          {error}
        </p>
      )}
    </div>
  );
};
