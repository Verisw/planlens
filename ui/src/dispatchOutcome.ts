import type { Messages } from "./i18n";
import type { DispatchOutcome, RequirementRequest, RunnerInfo } from "./types";

export type ToastKind = "success" | "info" | "error";

/** What the answer to "dispatch this" or "new requirement" says really happened. */
export function requestOutcome(
  request: RequirementRequest,
  kind: RunnerInfo["kind"] | undefined,
  deliveredToWaiters: number,
): DispatchOutcome {
  const { runnerLabel, id: requestId } = request;
  if (request.status === "failed") {
    const reason = request.outputTail?.trim().slice(-200) ?? "";
    return { status: "failed", reason, runnerLabel, requestId };
  }
  const nobodyListening = kind === "terminal" || request.status === "queued";
  if (kind === "inbox" || (nobodyListening && deliveredToWaiters === 0)) {
    return { status: "inbox" };
  }
  if (kind === "terminal") return { status: "waiting_terminal" };
  return { status: "sent", runnerLabel, requestId };
}

/** One wording for every way of handing work to an AI. */
export function describeDispatch(
  t: Messages,
  outcome: DispatchOutcome,
): { kind: ToastKind; text: string } {
  switch (outcome.status) {
    case "waiting_terminal":
      return { kind: "success", text: t.dispatchWaiting };
    case "sent":
      return { kind: "success", text: t.dispatchSent.replace("{name}", outcome.runnerLabel) };
    case "inbox":
      return { kind: "info", text: t.dispatchInbox };
    case "blocked":
      return { kind: "error", text: t.dispatchBlocked.replace("{reason}", outcome.reason) };
    case "failed":
      return {
        kind: "error",
        text: t.dispatchFailed
          .replace("{name}", outcome.runnerLabel ?? "AI")
          .replace("{reason}", outcome.reason),
      };
  }
}
