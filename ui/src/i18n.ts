import type {
  ActivityKind,
  ChangedFileStatus,
  HumanNodeState,
  NodeStatus,
  RiskLevel,
} from "./types";

export type Locale = "en" | "zh";

export const LOCALE_STORAGE_KEY = "planlens:locale";

export function resolveInitialLocale(opts?: {
  search?: string;
  stored?: string | null;
  navigatorLanguage?: string | null;
}): Locale {
  if (opts?.search) {
    try {
      const lang = new URLSearchParams(opts.search).get("lang");
      if (lang === "zh" || lang === "en") return lang;
    } catch {
      // Ignore malformed query string
    }
  }
  if (opts?.stored === "zh" || opts?.stored === "en") {
    return opts.stored;
  }
  if (opts?.navigatorLanguage?.toLowerCase().startsWith("zh")) {
    return "zh";
  }
  return "en";
}

export function loadInitialLocale(): Locale {
  let search = "";
  let stored: string | null = null;
  let navigatorLanguage: string | null = null;
  try {
    search = window.location.search;
  } catch {
    // Ignore missing window
  }
  try {
    stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions)
  }
  try {
    navigatorLanguage = navigator.language;
  } catch {
    // Ignore missing navigator
  }
  return resolveInitialLocale({ search, stored, navigatorLanguage });
}

export function persistLocale(locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // Ignore storage errors
  }
}

export interface Messages {
  pageTitle: string;
  languageSwitcherLabel: string;
  loadingWorkbench: string;
  unableToLoadTitle: string;
  noStateReturned: string;
  failedToLoadState: string;
  retry: string;
  demoBadge: string;
  readonlyBadge: string;
  detachedHead: string;
  baseRefLiteralWarning: string;
  verifiedSuffix: string;
  scopeDriftLabel: string;
  sseLive: string;
  sseConnecting: string;
  sseReconnecting: string;
  sseStreamTitlePrefix: string;
  unsavedChanges: string;
  copyAgentPromptCta: string;
  saveAndCopyPromptCta: string;
  dismissNotification: string;
  toastCopiedReadonly: string;
  toastSavedAndCopied: string;
  toastSavedWithDialog: string;
  toastSaveFailed: string;
  toastVerifiedPrefix: string;
  toastVerifyExitLabel: string;
  toastVerifyFailed: string;
  toastDiffLoadFailed: string;
  verifyModalTitle: string;
  verifyModalDescPrefix: string;
  verifyModalDescSuffix: string;
  verifyModalCloseLabel: string;
  verifyModalExactCmd: string;
  cancel: string;
  runCommand: string;
  driftModalCloseLabel: string;
  loadingDiff: string;
  couldNotLoadDiffPrefix: string;
  copyModalTitle: string;
  copyModalDescPrefix: string;
  copyModalDescSuffix: string;
  copyModalCloseLabel: string;
  done: string;
  statusVerified: string;
  statusUnverified: string;
  statusInProgress: string;
  statusNotStarted: string;
  statusFailed: string;
  blueprintFlowTitle: string;
  nodeSingular: string;
  nodePlural: string;
  noBlueprintNodesTitle: string;
  noBlueprintNodesDescBefore: string;
  noBlueprintNodesDescMiddle: string;
  noBlueprintNodesDescAfter: string;
  pendingBadgeSuffix: string;
  pendingTooltipSuffix: string;
  warningsTooltipSuffix: string;
  staleBadge: string;
  staleTooltip: string;
  scopeDriftFileSingular: string;
  scopeDriftFilePlural: string;
  scopeDriftOutsideSuffix: string;
  clickToPreviewDiff: string;
  projectEvidenceTitle: string;
  exitCodePrefix: string;
  noOutputCaptured: string;
  noDiffLines: string;
  riskHigh: string;
  riskMedium: string;
  riskLow: string;
  fileStatusAdded: string;
  fileStatusDeleted: string;
  fileStatusUntracked: string;
  fileStatusModified: string;
  assumptionStaleTooltip: string;
  assumptionStaleBadge: string;
  assumptionUnsavedBadge: string;
  decisionApproved: string;
  decisionOverridden: string;
  decisionRejected: string;
  recommendedPrefix: string;
  actionApprove: string;
  actionOverride: string;
  actionReject: string;
  selectReplacementOption: string;
  specifyOverrideChoice: string;
  recommendedTag: string;
  enterPreferredBehavior: string;
  noteLabelPrefix: string;
  notePlaceholderActive: string;
  notePlaceholderInactive: string;
  emptyInspectorTitle: string;
  emptyInspectorDesc: string;
  verifyDisabledDemo: string;
  verifyDisabledReadonly: string;
  verifyDisabledNoCmd: string;
  section1Subtitle: string;
  inputBefore: string;
  outputAfter: string;
  section2Title: string;
  section2Subtitle: string;
  noAssumptionsDeclared: string;
  generalNotesLabel: string;
  generalNotesPlaceholder: string;
  section3Title: string;
  section3Subtitle: string;
  matchedGitFilesTitle: string;
  matchedCountSuffix: string;
  noMatchedFiles: string;
  unmatchedExpectedPrefix: string;
  honestyScanTitle: string;
  zeroWarnings: string;
  warningSingularSuffix: string;
  warningPluralSuffix: string;
  honestyCleanMessage: string;
  latestEvidenceTitle: string;
  runningVerify: string;
  runVerifyCmd: string;
  verifyRequestFailedPrefix: string;
  noVerificationRunYet: string;
  staleEvidenceBadge: string;
  promptHeaderPrefix: string;
  promptBlueprintVersion: string;
  promptOverallStatus: string;
  promptBranch: string;
  promptBaseRef: string;
  promptHead: string;
  promptGitWarning: string;
  promptProgress: string;
  promptVerifiedWord: string;
  promptFailedWord: string;
  promptWarningsWord: string;
  promptScopeDriftWord: string;
  promptDecisionsTitle: string;
  promptNoOverridesWithApprovedPrefix: string;
  promptNoOverridesWithApprovedSuffix: string;
  promptNoDecisionsYet: string;
  promptOverridesTitle: string;
  promptRejectionsTitle: string;
  promptNotePrefix: string;
  promptOtherApprovedPrefix: string;
  promptOtherApprovedSuffix: string;
  promptNotesOnApprovedTitle: string;
  promptScopeDriftTitle: string;
  promptScopeDriftHint: string;
  promptHonestyWarningsTitle: string;
  promptMoreFindingsPrefix: string;
  promptMoreFindingsSuffix: string;
  promptFailedNodesTitle: string;
  promptUnknownExit: string;
  promptGeneralNotesTitle: string;
  unknownError: string;
  terminalWaitingPrefix: string;
  terminalWaitingSuffix: string;
  terminalReady: string;
  terminalStatusTooltipActive: string;
  terminalStatusTooltipIdle: string;
  confirmSendToTerminalCta: string;
  sendingToTerminal: string;
  copyOnlyCta: string;
  toastDeliveredToWaitersPrefix: string;
  toastDeliveredToWaitersSuffix: string;
  toastConfirmedSavedPrefix: string;
  toastConfirmedDemo: string;
  toastPromptCopied: string;
  activityStreamTitle: string;
  activityEmpty: string;
  activityCollapse: string;
  activityExpand: string;
  activityKindFileChanged: string;
  activityKindBlueprintUpdated: string;
  activityKindReviewSaved: string;
  activityKindReviewSubmitted: string;
  activityKindVerifyStart: string;
  activityKindVerifyDone: string;
  activityKindTerminalConnected: string;
  activityKindTerminalDisconnected: string;
  activityKindAgentNote: string;
  liveStreamBadge: string;
  liveStreamWaiting: string;
  sourceBlueprintJson: string;
  sourceAutoPlan: string;
  sourceGitAuto: string;
  scopeBaselineLabel: string;
  scopeAcceptBtn: string;
  scopeAcceptTitle: string;
  scopeRebaseBtn: string;
  scopeRebaseTitle: string;
  toastScopeAcceptedPrefix: string;
  toastScopeRebasedPrefix: string;
  toastScopeActionFailed: string;
  humanNeedsDecision: string;
  humanReviewWithDecision: string;
  humanNeedsRework: string;
  humanBlockedUpstream: string;
  humanInProgress: string;
  humanReadyForReview: string;
  humanAccepted: string;
  humanWaiting: string;
  lifecycleStagePlan: string;
  lifecycleStageBuild: string;
  lifecycleStageVerify: string;
  lifecycleStageDone: string;
  lifecycleStageWaiting: string;
  lifecycleLayerLabel: string;
  lifecycleBarTooltip: string;
  blueprintGoalPrefix: string;
  dagUpstreamBadge: string;
  dagDownstreamBadge: string;
  lineageCardTitle: string;
  lineageOriginLabel: string;
  lineageOriginKindGoal: string;
  lineageOriginKindDecision: string;
  lineageOriginKindRequirement: string;
  lineageOriginKindDependency: string;
  lineageOriginFallbackGoal: string;
  lineageUpstreamLabel: string;
  lineageUpstreamNone: string;
  lineageDownstreamLabel: string;
  lineageDownstreamNone: string;
  lineageTimelineLabel: string;
  timelineKindOrigin: string;
  timelineKindDecision: string;
  timelineKindCode: string;
  timelineKindVerifyPass: string;
  timelineKindVerifyFail: string;
  timelineKindRework: string;
  timelineKindAccepted: string;
  saveFeedbackCta: string;
  copyToAgentBtn: string;
  diffWrapLines: string;
  proofVerifiedEvidence: string;
  proofSourceExists: string;
  proofUnverifiedClaim: string;
  staleSignoffBanner: string;
  signoffReacceptBtn: string;
  staleSignoffRunVerifyBtn: string;
  staleSignoffNeedVerifyHint: string;
  staleSignoffNeedReacceptHint: string;
  staleSignoffFailedHint: string;
  iterationDeliveredBadge: string;
  iterationExpandBtn: string;
  iterationCollapseBtn: string;
  iterationNodesCountSuffix: string;
  iterationArchiveBtn: string;
  iterationArchivingBtn: string;
  iterationArchivedToastPrefix: string;
  iterationFoldAllBtn: string;
  autoReverifiedNotice: string;
  autoReverifyPendingNotice: string;
  reworkedHealedNotePrefix: string;
  reworkSourceBadge: string;
  overrideSelectedNote: string;
  verifyFilterWarningLabel: string;
  reworkDetailSignoffPrefix: string;
  reworkDetailSignoffEmpty: string;
  reworkDetailOverridePrefix: string;
  reworkDetailRejectPrefix: string;
  reworkDetailUpstreamPrefix: string;
  reworkDetailUpstreamSuffix: string;
  scenarioPlayingBadge: string;
  fleetLabel: string;
  fleetActiveTitle: string;
  fleetCurrentBadge: string;
  fleetNeedsAttentionSuffix: string;
  fleetQuietSection: string;
  fleetNotifyToggle: string;
  fleetNotifyActive: string;
  fleetNotifyTitle: string;
  fleetFlaggedToastPrefix: string;
  tryItTitle: string;
  tryItPresetsLabel: string;
  tryItInputLabel: string;
  tryItRunBtn: string;
  tryItRunningBtn: string;
  tryItExpectedHintPrefix: string;
  tryItActualOutputLabel: string;
  tryItNoOutput: string;
  tryItDisabledHint: string;
  tryItTimedOut: string;
  flagStepBtn: string;
  flagStepPlaceholder: string;
  flagStepSubmitBtn: string;
  attentionQueueLabel: string;
  attentionAllClear: string;
  attentionNextBtn: string;
  scenarioBarTitle: string;
  scenarioKindHappy: string;
  scenarioKindEdge: string;
  scenarioKindFailure: string;
  scenarioPrev: string;
  scenarioNext: string;
  scenarioPlay: string;
  scenarioPause: string;
  scenarioExit: string;
  scenarioInput: string;
  scenarioRule: string;
  scenarioOutput: string;
  scenarioStepPrefix: string;
  impactedBadge: string;
  consequencePreviewTitle: string;
  consequenceBefore: string;
  consequenceAfter: string;
  consequencePros: string;
  consequenceCons: string;
  consequenceAffectedNodes: string;
  consequenceExtraFiles: string;
  consequenceUseOption: string;
  signoffAcceptedBtn: string;
  signoffReworkBtn: string;
  signoffReworkPlaceholder: string;
  signoffDownstreamWarning: string;
  signoffReworkReasonsTitle: string;
  signoffClearBtn: string;
  ciPassLabel: string;
  ciFailLabel: string;
  ciNoneLabel: string;
  behaviorDeltasTitle: string;
  behaviorProofsTitle: string;
  behaviorProofBefore: string;
  behaviorProofAfter: string;
  drawerCodeDiffsTitle: string;
  drawerCiChecksTitle: string;
  drawerExpand: string;
  drawerCollapse: string;
  viewTabFocus: string;
  viewTabMap: string;
  focusNeedsYouTitle: string;
  focusOtherStepsTitle: string;
  focusDriftNotice: string;
  focusDriftInspectBtn: string;
  techDetailsDrawerTitle: string;
  outcomesTitle: string;
  nextAttentionItemBtn: string;
  scopeDriftModalTitle: string;
  scopeDriftAcceptIntoNode: string;
  scopeDriftAllFilesLabel: string;
  scopeDriftExplainLoading: string;
  scopeDriftCausedByLabel: string;
  scopeDriftReasonLabel: string;
  scopeDriftHighlightsLabel: string;
  scopeDriftReferencedByLabel: string;
  scopeDriftRelatedCommitsLabel: string;
  scopeDriftSuggestedNodeLabel: string;
  scopeDriftTargetNodeLabel: string;
  scopeDriftAcceptTargetBtn: string;
  scopeDriftShowRawDiffBtn: string;
  scopeDriftHideRawDiffBtn: string;
  saveFeedbackShortCta: string;
  copyFeedbackLink: string;
  mapTitle: string;
  mapSubtitle: string;
  viewTabFleet: string;
  fleetCockpitTitle: string;
  fleetCockpitSubtitle: string;
  fleetQueueTitle: string;
  fleetQueueSubtitle: string;
  fleetQueueEmpty: string;
  fleetOpenItemBtn: string;
  fleetOpenWorkspaceBtn: string;
  fleetDetachBtn: string;
  fleetDetachConfirmBtn: string;
  fleetDetachCancelBtn: string;
  fleetDetachTitle: string;
  fleetDetachingBtn: string;
  fleetDetachToastOk: string;
  fleetDetachSelfStoppedToast: string;
  fleetDetachToastErr: string;
  fleetWorkerWaitingBadge: string;
  fleetWorkerActiveBadge: string;
  fleetProgressSuffix: string;
  fleetHasTryItTag: string;
  fleetDriftPillSuffix: string;
  fleetBackToFleetBtn: string;
  newRequestBtn: string;
  newRequestModalTitle: string;
  newRequestModalSubtitle: string;
  newRequestWorkspaceLabel: string;
  newRequestTitleLabel: string;
  newRequestTitlePlaceholder: string;
  newRequestOutcomeLabel: string;
  newRequestOutcomePlaceholder: string;
  newRequestDependsLabel: string;
  newRequestDependsAutoHint: string;
  newRequestRelationLabel: string;
  newRequestRelationAuto: string;
  newRequestRelationExtends: string;
  newRequestRelationDepends: string;
  newRequestRelationFixes: string;
  newRequestRelationParallel: string;
  newRequestRelationNotePlaceholder: string;
  newRequestEdgePreviewPrefix: string;
  newRequestEdgePreviewParallel: string;
  sharedFilesUpdatedNoticePrefix: string;
  sharedFilesRegressionVerifyBtn: string;
  newRequestRunnerLabel: string;
  newRequestRunnerHint: string;
  newRequestRunnerAvailable: string;
  newRequestRunnerUnavailable: string;
  newRequestRunnerTerminalLive: string;
  newRequestSubmitBtn: string;
  newRequestSubmittingBtn: string;
  newRequestToastDispatched: string;
  newRequestToastQueued: string;
  newRequestToastRunning: string;
  requestsStripTitle: string;
  requestStatusQueued: string;
  requestStatusDispatched: string;
  requestStatusRunning: string;
  requestStatusDone: string;
  requestStatusFailed: string;
  launchProjectBtn: string;
  launchModalTitle: string;
  launchModalSubtitle: string;
  launchTabOrcaAttach: string;
  launchTabOrcaNew: string;
  launchTabLocalNew: string;
  launchOrcaUnavailable: string;
  launchLocalAttachTitle: string;
  launchLocalAttachDesc: string;
  launchLocalAttachPlaceholder: string;
  launchLocalBrowseBtn: string;
  launchLocalBrowsingBtn: string;
  launchLocalBrowseUnsupported: string;
  launchOrcaSectionTitle: string;
  launchOrcaNoWorktrees: string;
  launchOrcaSearchPlaceholder: string;
  launchOrcaAttachedBadge: string;
  launchOrcaOpenExistingBtn: string;
  launchOrcaAttachBtn: string;
  launchOrcaAttachingBtn: string;
  launchRepoLabel: string;
  launchWorktreeNameLabel: string;
  launchWorktreeNamePlaceholder: string;
  launchProjectTitleLabel: string;
  launchProjectGoalLabel: string;
  launchProjectGoalPlaceholder: string;
  launchInitialAgentLabel: string;
  launchInitialAgentNone: string;
  launchInitialPromptLabel: string;
  launchInitialPromptPlaceholder: string;
  launchParentDirLabel: string;
  launchFolderNameLabel: string;
  launchCreateSubmitBtn: string;
  launchCreatingBtn: string;
  launchToastReady: string;
  orcaTerminalsSuffix: string;
  orcaFocusBtn: string;
  terminalCloseBtn: string;
  terminalClosingBtn: string;
  terminalClosedBadge: string;
  terminalReapedToastPrefix: string;
  terminalReapedToastSuffix: string;
  terminalManualClosedToast: string;
  terminalCloseFailedToast: string;
  orcaFocusedToast: string;
  newRequestRunnerOrcaBadge: string;
  roughPreviewBannerTitle: string;
  roughPreviewBannerDesc: string;
  roughPreviewSynthesizeBtn: string;
  roughPreviewSynthesizingBtn: string;
  roughPreviewToastOk: string;
  emptyDagTitle: string;
  emptyDagDesc: string;
  emptyDagNewReqBtn: string;
  dispatchSectionTitle: string;
  dispatchOpenBtn: string;
  dispatchRetryBtn: string;
  dispatchSubmitBtn: string;
  dispatchSubmittingBtn: string;
  dispatchExtraPlaceholder: string;
  dispatchToastOk: string;
  runnerModelLabel: string;
  runnerModelDefaultOption: string;
  runnerModelCustomOption: string;
  runnerModelCustomPlaceholder: string;
  runnerModelHint: string;
  runnerModelDefaultBadge: string;
  dispatchFeedbackBtn: string;
  dispatchOutputToggle: string;
  timelineKindDispatch: string;
  allAcceptedBannerTitle: string;
  allAcceptedBannerBtn: string;
  deliveryStageLabel: string;
  deliveryOpenBtn: string;
  deliveryModalTitle: string;
  deliveryModalSubtitle: string;
  deliveryChecklistTitle: string;
  deliveryCheckAccepted: string;
  deliveryCheckVerified: string;
  deliveryCheckBlockers: string;
  deliveryCheckBlockersClear: string;
  deliveryCheckUncommitted: string;
  deliveryReadyBadge: string;
  deliveryNotReadyBadge: string;
  deliveryVerifyAllBtn: string;
  deliveryVerifyAllConfirmPrefix: string;
  deliveryVerifyAllConfirmSuffix: string;
  deliveryVerifyAllRunningBtn: string;
  deliveryVerifyAllDonePrefix: string;
  deliveryCommitSectionTitle: string;
  deliveryCommitSafetyBadge: string;
  deliveryCommitMessageLabel: string;
  deliveryCommitSubmitBtn: string;
  deliveryCommitSubmittingBtn: string;
  deliveryCommitCleanNote: string;
  deliveryCommitToastOk: string;
  deliveryCopySummaryBtn: string;
  deliveryCopySummaryToastOk: string;
  deliveryNextRoundBtn: string;
  deliveryNextRoundToastOk: string;
  deliveryMoreFilesSuffix: string;
  themeSwitchToLight: string;
  themeSwitchToDark: string;
  themeNameDark: string;
  themeNameLight: string;
  cmdPaletteOpenLabel: string;
  cmdPalettePlaceholder: string;
  cmdPaletteEmpty: string;
  cmdPaletteGroupActions: string;
  cmdPaletteGroupNodes: string;
  cmdPaletteGroupWorkspaces: string;
  cmdPaletteActionFleet: string;
  cmdPaletteActionMap: string;
  cmdPaletteActionFocus: string;
  cmdPaletteActionTheme: string;
  cmdPaletteActionLang: string;
  cmdPaletteActionNewReq: string;
  cmdPaletteActionDelivery: string;
  cmdPaletteActionCopyPrompt: string;
  cmdPaletteActionNextAttention: string;
  cmdPaletteHintNavigate: string;
  cmdPaletteHintSelect: string;
  cmdPaletteHintClose: string;
  canvasZoomIn: string;
  canvasZoomOut: string;
  canvasFitView: string;
  canvasResetZoom: string;
  canvasLegendUpstream: string;
  canvasLegendDownstream: string;
  canvasLegendImpact: string;
  canvasFilesChipSuffix: string;
  canvasTryItChip: string;
  canvasPendingChipSuffix: string;
  fleetKpiWorkspaces: string;
  fleetKpiTerminalsSuffix: string;
  fleetKpiAttention: string;
  fleetKpiAttentionClear: string;
  fleetKpiProgress: string;
  fleetKpiHealth: string;
  fleetKpiHealthClean: string;
  fleetKpiHealthDriftSuffix: string;
  fleetKpiHealthWarningsSuffix: string;
  inspectorStatFiles: string;
  inspectorStatVerify: string;
  inspectorStatLineage: string;
  inspectorStatNotRun: string;
  tryItCopyOutput: string;
  tryItCopiedOutput: string;
  contextOpenBtn: string;
  contextModalTitle: string;
  contextModalSubtitle: string;
  contextTabAudit: string;
  contextTabRules: string;
  contextTabPacket: string;
  contextStatusSynced: string;
  contextStatusAttention: string;
  contextStatusDrifted: string;
  contextRevLabel: string;
  contextPackSyncedBadge: string;
  contextPackUnsyncedBadge: string;
  contextKpiScore: string;
  contextKpiInvariants: string;
  contextKpiDecisions: string;
  contextKpiTokens: string;
  contextLayersTitle: string;
  contextLayer1Title: string;
  contextLayer1Desc: string;
  contextLayer2Title: string;
  contextLayer2Desc: string;
  contextLayer3Title: string;
  contextLayer3Desc: string;
  contextLayer4Title: string;
  contextLayer4Desc: string;
  contextIssuesTitle: string;
  contextIssuesClear: string;
  contextActiveDispatchesTitle: string;
  contextActiveOutdatedBadge: string;
  contextActiveEmpty: string;
  contextJumpToNodeBtn: string;
  contextSeverityHigh: string;
  contextSeverityMedium: string;
  contextSeverityLow: string;
  contextInvariantsTitle: string;
  contextInvariantsEmpty: string;
  contextInvariantTitlePlaceholder: string;
  contextInvariantRulePlaceholder: string;
  contextInvariantAddBtn: string;
  contextInvariantDeleteBtn: string;
  contextInvariantScopePlaceholder: string;
  contextInvariantScopeGlobalBadge: string;
  contextInvariantScopeScopedPrefix: string;
  contextDecisionSettledBadge: string;
  contextDecisionPromotedBadge: string;
  contextDecisionPromoteBtn: string;
  contextDecisionPromotedToast: string;
  contextInvariantEnabled: string;
  contextInvariantDisabled: string;
  contextCatArchitecture: string;
  contextCatProduct: string;
  contextCatUi: string;
  contextCatQuality: string;
  contextCatBoundary: string;
  contextSettingsTitle: string;
  contextAutoInjectLabel: string;
  contextTokenBudgetLabel: string;
  contextDriftPolicyLabel: string;
  contextDriftPolicyWarn: string;
  contextDriftPolicyBlock: string;
  contextSaveBtn: string;
  contextSavingBtn: string;
  contextSavedToast: string;
  contextLockedDecisionsTitle: string;
  contextLockedDecisionsEmpty: string;
  contextAcceptedContractsTitle: string;
  contextAcceptedContractsEmpty: string;
  contextContractFreshBadge: string;
  contextContractStaleBadge: string;
  contextTargetLabel: string;
  contextTargetGlobal: string;
  contextTruncatedBadge: string;
  contextSyncBtn: string;
  contextSyncingBtn: string;
  contextSyncedToast: string;
  contextCopyBtn: string;
  contextCopiedToast: string;
  contextReadonlyNote: string;
  newReqContextBannerTitle: string;
  newReqContextRulesSuffix: string;
  newReqContextDecisionsSuffix: string;
  newReqContextBaselinesSuffix: string;
  newReqContextDriftWarn: string;
  newReqContextForceCheckbox: string;
  contextStaleServerError: string;
}

export const MESSAGES: Record<Locale, Messages> = {
  en: {
    pageTitle: "planlens — Visual Blueprint Workbench",
    languageSwitcherLabel: "Select display language",
    loadingWorkbench: "Loading planlens workbench...",
    unableToLoadTitle: "Unable to load workbench state",
    noStateReturned: "No state returned from /api/state.",
    failedToLoadState: "Failed to load workbench state",
    retry: "Retry",
    demoBadge: "DEMO",
    readonlyBadge: "READONLY",
    detachedHead: "(detached)",
    baseRefLiteralWarning: 'baseRef is literal "HEAD"; committed edits may not appear in diffs.',
    verifiedSuffix: "verified",
    scopeDriftLabel: "Scope Drift",
    sseLive: "Live",
    sseConnecting: "Connecting",
    sseReconnecting: "Reconnecting",
    sseStreamTitlePrefix: "Live event stream",
    unsavedChanges: "Unsaved changes",
    copyAgentPromptCta: "Copy Agent Prompt",
    saveAndCopyPromptCta: "Save Review & Copy Agent Prompt",
    dismissNotification: "Dismiss notification",
    toastCopiedReadonly: "Agent prompt copied (read-only mode)",
    toastSavedAndCopied: "Review saved & agent prompt copied",
    toastSavedWithDialog: "Review saved — copy prompt from dialog",
    toastSaveFailed: "Failed to save review",
    toastVerifiedPrefix: "Verified",
    toastVerifyExitLabel: "exit",
    toastVerifyFailed: "Verification failed",
    toastDiffLoadFailed: "Failed to load diff",
    verifyModalTitle: "Confirm Verification Command",
    verifyModalDescPrefix: "PlanLens will execute this command declared in ",
    verifyModalDescSuffix:
      " inside your workspace. You will only be asked once per unique command in this session.",
    verifyModalCloseLabel: "Close confirmation dialog",
    verifyModalExactCmd: "Exact Command",
    cancel: "Cancel",
    runCommand: "Run Command",
    driftModalCloseLabel: "Close diff preview",
    loadingDiff: "Loading diff...",
    couldNotLoadDiffPrefix: "Could not load diff:",
    copyModalTitle: "Copy Agent Prompt",
    copyModalDescPrefix: "Automatic clipboard access was unavailable. Press ",
    copyModalDescSuffix: " to copy the structured Markdown prompt below.",
    copyModalCloseLabel: "Close copy dialog",
    done: "Done",
    statusVerified: "Verified",
    statusUnverified: "Unverified",
    statusInProgress: "In Progress",
    statusNotStarted: "Not Started",
    statusFailed: "Failed",
    blueprintFlowTitle: "Blueprint Flow",
    nodeSingular: "node",
    nodePlural: "nodes",
    noBlueprintNodesTitle: "No blueprint nodes loaded",
    noBlueprintNodesDescBefore: "Create ",
    noBlueprintNodesDescMiddle: " or run with ",
    noBlueprintNodesDescAfter: " to inspect a sample plan.",
    pendingBadgeSuffix: "pending",
    pendingTooltipSuffix: "assumption(s) pending review",
    warningsTooltipSuffix: "honesty scan warning(s)",
    staleBadge: "stale",
    staleTooltip: "Matched files changed after the latest verification run",
    scopeDriftFileSingular: "file",
    scopeDriftFilePlural: "files",
    scopeDriftOutsideSuffix: "outside blueprint",
    clickToPreviewDiff: "Click to preview diff",
    projectEvidenceTitle: "Project-Level Evidence",
    exitCodePrefix: "exit",
    noOutputCaptured: "(no output captured)",
    noDiffLines: "No unified diff lines available for this file.",
    riskHigh: "high risk",
    riskMedium: "medium risk",
    riskLow: "low risk",
    fileStatusAdded: "added",
    fileStatusDeleted: "deleted",
    fileStatusUntracked: "untracked",
    fileStatusModified: "modified",
    assumptionStaleTooltip: "This assumption statement changed after your prior review decision",
    assumptionStaleBadge: "stale",
    assumptionUnsavedBadge: "unsaved",
    decisionApproved: "Approved",
    decisionOverridden: "Overridden",
    decisionRejected: "Rejected",
    recommendedPrefix: "Recommended:",
    actionApprove: "Approve",
    actionOverride: "Override",
    actionReject: "Reject",
    selectReplacementOption: "Select replacement option:",
    specifyOverrideChoice: "Specify override choice:",
    recommendedTag: "recommended",
    enterPreferredBehavior: "Enter preferred behavior...",
    noteLabelPrefix: "Note for assumption",
    notePlaceholderActive: "Optional note or constraint for the agent...",
    notePlaceholderInactive: "Choose Approve, Override, or Reject to add a note",
    emptyInspectorTitle: "Select a blueprint node",
    emptyInspectorDesc:
      "Click any node in the Blueprint Flow to inspect its intent, assumptions, diffs, and verification evidence.",
    verifyDisabledDemo: "Verification is disabled in demo mode",
    verifyDisabledReadonly: "Verification is disabled in read-only mode",
    verifyDisabledNoCmd: "This node does not declare a verifyCmd",
    section1Subtitle: "1 · Intent & Concrete Example",
    inputBefore: "Input / Before",
    outputAfter: "Output / After",
    section2Title: "Assumptions & Decisions",
    section2Subtitle: "2 · Human Review Gate",
    noAssumptionsDeclared: "No explicit assumptions declared for this node.",
    generalNotesLabel: "General Review Notes (included in saved review & copied agent prompt)",
    generalNotesPlaceholder: "Any cross-cutting feedback or constraints...",
    section3Title: "Deterministic Reality Check",
    section3Subtitle: "3 · Git Diff, Honesty Scan & Evidence",
    matchedGitFilesTitle: "Matched Git Files",
    matchedCountSuffix: "matched",
    noMatchedFiles: "No changed files currently match this node's expected globs.",
    unmatchedExpectedPrefix: "Unmatched expected:",
    honestyScanTitle: "Honesty Scan",
    zeroWarnings: "0 warnings",
    warningSingularSuffix: "warning",
    warningPluralSuffix: "warnings",
    honestyCleanMessage:
      "No TODO/FIXME/PLACEHOLDER/mock/stub markers found in non-test added lines.", // planlens-ignore
    latestEvidenceTitle: "Latest Verification Evidence",
    runningVerify: "Running...",
    runVerifyCmd: "Run verifyCmd",
    verifyRequestFailedPrefix: "Verification request failed:",
    noVerificationRunYet: "No verification run recorded for this node yet.",
    staleEvidenceBadge: "Stale evidence",
    promptHeaderPrefix: "# PlanLens Review Feedback:",
    promptBlueprintVersion: "Blueprint version:",
    promptOverallStatus: "Overall status:",
    promptBranch: "Branch:",
    promptBaseRef: "Base ref:",
    promptHead: "HEAD:",
    promptGitWarning: "Git warning:",
    promptProgress: "Progress:",
    promptVerifiedWord: "verified",
    promptFailedWord: "failed",
    promptWarningsWord: "honesty warning(s)",
    promptScopeDriftWord: "scope-drift file(s)",
    promptDecisionsTitle: "## Review Decisions",
    promptNoOverridesWithApprovedPrefix: "- No overrides or rejections (",
    promptNoOverridesWithApprovedSuffix: " assumption(s) approved).",
    promptNoDecisionsYet: "- No assumption decisions recorded yet.",
    promptOverridesTitle: "### Overrides",
    promptRejectionsTitle: "### Rejections",
    promptNotePrefix: "Note:",
    promptOtherApprovedPrefix: "- (",
    promptOtherApprovedSuffix: " other assumption(s) approved.)",
    promptNotesOnApprovedTitle: "## Notes on Approved Assumptions",
    promptScopeDriftTitle: "## Scope Drift (Files Outside Blueprint)",
    promptScopeDriftHint:
      "Please justify these out-of-blueprint edits, revert unintended changes, or update `.planlens/blueprint.json`.",
    promptHonestyWarningsTitle: "## Honesty Scan Warnings",
    promptMoreFindingsPrefix: "...and ",
    promptMoreFindingsSuffix: " more",
    promptFailedNodesTitle: "## Failed Verification Nodes",
    promptUnknownExit: "unknown",
    promptGeneralNotesTitle: "## General Notes",
    unknownError: "Unknown error",
    terminalWaitingPrefix: "Terminal Waiting (",
    terminalWaitingSuffix: ")",
    terminalReady: "Terminal Ready",
    terminalStatusTooltipActive:
      "A `planlens wait` terminal listener is attached and will receive your confirmation instantly.",
    terminalStatusTooltipIdle:
      "Confirmation writes .planlens/review-feedback.md and pushes live to `planlens open` / `planlens wait`.",
    confirmSendToTerminalCta: "Confirm & Send to Terminal",
    sendingToTerminal: "Sending...",
    copyOnlyCta: "Copy",
    toastDeliveredToWaitersPrefix: "Confirmed & delivered directly to ",
    toastDeliveredToWaitersSuffix: " waiting terminal(s)",
    toastConfirmedSavedPrefix: "Confirmed & saved feedback to ",
    toastConfirmedDemo:
      "Confirmed in demo mode (zero disk writes; live event pushed to open terminal)",
    toastPromptCopied: "Agent prompt copied",
    activityStreamTitle: "Live Activity Stream",
    activityEmpty: "Watching workspace files, verification logs, and terminal listeners...",
    activityCollapse: "Hide",
    activityExpand: "Show",
    activityKindFileChanged: "file",
    activityKindBlueprintUpdated: "blueprint",
    activityKindReviewSaved: "saved",
    activityKindReviewSubmitted: "review",
    activityKindVerifyStart: "verify",
    activityKindVerifyDone: "done",
    activityKindTerminalConnected: "terminal",
    activityKindTerminalDisconnected: "terminal",
    activityKindAgentNote: "agent",
    liveStreamBadge: "LIVE",
    liveStreamWaiting: "Running command, waiting for output...",
    sourceBlueprintJson: "Blueprint JSON",
    sourceAutoPlan: "0-Token · Auto Plan",
    sourceGitAuto: "0-Token · Git Auto",
    scopeBaselineLabel: "Baseline:",
    scopeAcceptBtn: "Accept",
    scopeAcceptTitle: "Add this file to the selected node's expectedFiles",
    scopeRebaseBtn: "Rebase to HEAD",
    scopeRebaseTitle: "Move blueprint baseRef to current HEAD commit",
    toastScopeAcceptedPrefix: "Added to blueprint: ",
    toastScopeRebasedPrefix: "Blueprint baseRef moved to ",
    toastScopeActionFailed: "Scope action failed",
    humanNeedsDecision: "1. Decide First",
    humanReviewWithDecision: "3. Verify + Decide",
    humanNeedsRework: "2. Reworking",
    humanBlockedUpstream: "Blocked",
    humanInProgress: "2. Building",
    humanReadyForReview: "3. Ready to Verify",
    humanAccepted: "✓ Accepted",
    humanWaiting: "Not Started",
    lifecycleStagePlan: "1. Decide",
    lifecycleStageBuild: "2. Building",
    lifecycleStageVerify: "3. Verify",
    lifecycleStageDone: "✓ Accepted",
    lifecycleStageWaiting: "Not Started",
    lifecycleLayerLabel: "Phase",
    lifecycleBarTooltip: "Lifecycle: 1. Decide → 2. Build → 3. Verify",
    blueprintGoalPrefix: "Goal:",
    dagUpstreamBadge: "↑ Upstream",
    dagDownstreamBadge: "↓ Downstream",
    lineageCardTitle: "Lineage & History",
    lineageOriginLabel: "Why it exists",
    lineageOriginKindGoal: "From Goal",
    lineageOriginKindDecision: "From Decision",
    lineageOriginKindRequirement: "Requirement",
    lineageOriginKindDependency: "Prerequisite",
    lineageOriginFallbackGoal: "Broken down from project goal",
    lineageUpstreamLabel: "Depends on",
    lineageUpstreamNone: "Starting milestone (no upstream prerequisites)",
    lineageDownstreamLabel: "Unlocks",
    lineageDownstreamNone: "Final deliverable (no downstream nodes)",
    lineageTimelineLabel: "Progress log",
    timelineKindOrigin: "Planned",
    timelineKindDecision: "Decided",
    timelineKindCode: "Code updated",
    timelineKindVerifyPass: "Verified",
    timelineKindVerifyFail: "Check failed",
    timelineKindRework: "Sent back",
    timelineKindAccepted: "Accepted",
    saveFeedbackCta: "Save Feedback",
    copyToAgentBtn: "Copy for Agent",
    diffWrapLines: "Wrap",
    proofVerifiedEvidence: "Verified Run",
    proofSourceExists: "AI Claim · Source Exists",
    proofUnverifiedClaim: "AI Claim (Unverified)",
    staleSignoffBanner:
      "Files changed or checks failed after your previous sign-off. Please re-review.",
    signoffReacceptBtn: "Re-accept",
    staleSignoffRunVerifyBtn: "Run Verify",
    staleSignoffNeedVerifyHint:
      "Code changed after the last verification run. Click Run Verify first, then Re-accept and Save.",
    staleSignoffNeedReacceptHint:
      "Checks pass, but files changed after your prior sign-off. Click Re-accept and Save Feedback to restore Accepted.",
    staleSignoffFailedHint:
      "Verification failed or honesty warnings remain. Fix the issue and re-run verification first.",
    iterationDeliveredBadge: "Delivered",
    iterationExpandBtn: "Expand",
    iterationCollapseBtn: "Fold",
    iterationNodesCountSuffix: " capabilities",
    iterationArchiveBtn: "Seal accepted",
    iterationArchivingBtn: "Sealing...",
    iterationArchivedToastPrefix: "Sealed iteration: ",
    iterationFoldAllBtn: "Fold delivered",
    autoReverifiedNotice: "Auto re-verified after code update — stays Accepted.",
    autoReverifyPendingNotice:
      "Code changed after verification; running background verification...",
    reworkedHealedNotePrefix: "Previously sent back:",
    reworkSourceBadge: "Origin",
    overrideSelectedNote: "Option changed (pending save)",
    verifyFilterWarningLabel: "Verify command excludes tests via filter flag",
    reworkDetailSignoffPrefix: "Sent back for rework",
    reworkDetailSignoffEmpty: "Marked for rework by human sign-off",
    reworkDetailOverridePrefix: "Option changed",
    reworkDetailRejectPrefix: "Assumption rejected",
    reworkDetailUpstreamPrefix: "Blocked by upstream",
    reworkDetailUpstreamSuffix: "requiring rework",
    scenarioPlayingBadge: "Playing",
    fleetLabel: "Fleet",
    fleetActiveTitle: "Active Worktrees",
    fleetCurrentBadge: "Current",
    fleetNeedsAttentionSuffix: "need you",
    fleetQuietSection: "Running quietly",
    fleetNotifyToggle: "Notify",
    fleetNotifyActive: "Alerts on",
    fleetNotifyTitle: "Browser alert when attention count rises in background",
    fleetFlaggedToastPrefix: "Flagged step for rework:",
    tryItTitle: "Live Try-It (No Code Needed)",
    tryItPresetsLabel: "Presets",
    tryItInputLabel: "Input",
    tryItRunBtn: "Run Try-It",
    tryItRunningBtn: "Running...",
    tryItExpectedHintPrefix: "Expected:",
    tryItActualOutputLabel: "Actual Output",
    tryItNoOutput: "(no output)",
    tryItDisabledHint: "Disabled in demo or read-only mode",
    tryItTimedOut: "Timed out (15s)",
    flagStepBtn: "Flag this step",
    flagStepPlaceholder: "Describe the expected outcome for this step...",
    flagStepSubmitBtn: "Mark Rework",
    attentionQueueLabel: "Needs You",
    attentionAllClear: "All clear",
    attentionNextBtn: "Next",
    scenarioBarTitle: "Scenario Walkthrough",
    scenarioKindHappy: "Happy path",
    scenarioKindEdge: "Edge case",
    scenarioKindFailure: "Rework / Failure",
    scenarioPrev: "Prev",
    scenarioNext: "Next",
    scenarioPlay: "Play",
    scenarioPause: "Pause",
    scenarioExit: "Exit",
    scenarioInput: "Input",
    scenarioRule: "Rule / Decision",
    scenarioOutput: "Output",
    scenarioStepPrefix: "Step",
    impactedBadge: "Impacted",
    consequencePreviewTitle: "Consequence Preview",
    consequenceBefore: "Before / Default",
    consequenceAfter: "If you pick this",
    consequencePros: "Pros",
    consequenceCons: "Trade-offs",
    consequenceAffectedNodes: "Affected nodes:",
    consequenceExtraFiles: "Extra files:",
    consequenceUseOption: "Select this option",
    signoffAcceptedBtn: "Looks Good",
    signoffReworkBtn: "Send Back for Rework",
    signoffReworkPlaceholder:
      "What should change? Downstream nodes will be flagged automatically...",
    signoffDownstreamWarning: "Downstream cascade:",
    signoffReworkReasonsTitle: "Rework Required",
    signoffClearBtn: "Reset",
    ciPassLabel: "CI ok",
    ciFailLabel: "CI fail",
    ciNoneLabel: "CI —",
    behaviorDeltasTitle: "Behavior Changes",
    behaviorProofsTitle: "Real Behavior Proofs",
    behaviorProofBefore: "Before",
    behaviorProofAfter: "After / Actual",
    drawerCodeDiffsTitle: "Raw Code Diffs",
    drawerCiChecksTitle: "Technical Checks & Run Log (CI)",
    drawerExpand: "Expand",
    drawerCollapse: "Collapse",
    viewTabFocus: "Focus",
    viewTabMap: "Map",
    focusNeedsYouTitle: "Needs You",
    focusOtherStepsTitle: "Other Steps",
    focusDriftNotice: "unplanned",
    focusDriftInspectBtn: "Inspect",
    techDetailsDrawerTitle: "Technical Details (Files, Diffs, CI & Notes)",
    outcomesTitle: "What Changed",
    nextAttentionItemBtn: "Next →",
    scopeDriftModalTitle: "Unplanned File Changes",
    scopeDriftAcceptIntoNode: "Accept into selected",
    scopeDriftAllFilesLabel: "Files",
    scopeDriftExplainLoading: "Analyzing change origin and rationale...",
    scopeDriftCausedByLabel: "Caused by",
    scopeDriftReasonLabel: "Why this file changed",
    scopeDriftHighlightsLabel: "Key changes",
    scopeDriftReferencedByLabel: "Imported by",
    scopeDriftRelatedCommitsLabel: "Related commits",
    scopeDriftSuggestedNodeLabel: "Suggested owner",
    scopeDriftTargetNodeLabel: "Assign to node",
    scopeDriftAcceptTargetBtn: "Accept into node",
    scopeDriftShowRawDiffBtn: "Show raw diff",
    scopeDriftHideRawDiffBtn: "Hide raw diff",
    saveFeedbackShortCta: "Save Feedback",
    copyFeedbackLink: "Copy Prompt",
    mapTitle: "Dependency Map",
    mapSubtitle: "How decisions and steps connect",
    viewTabFleet: "Fleet",
    fleetCockpitTitle: "AI Worktree Fleet",
    fleetCockpitSubtitle: "Click any worktree to inspect its DAG inside this tab",
    fleetQueueTitle: "Unified Action Queue",
    fleetQueueSubtitle:
      "All blocking decisions, reworks, and ready verifications across every worker",
    fleetQueueEmpty: "All AI workers are running smoothly — nothing needs your input right now.",
    fleetOpenItemBtn: "Handle →",
    fleetOpenWorkspaceBtn: "Open DAG →",
    fleetDetachBtn: "Remove",
    fleetDetachConfirmBtn: "Confirm remove",
    fleetDetachCancelBtn: "Cancel",
    fleetDetachTitle:
      "Remove from PlanLens (stops local PlanLens server only; keeps all project files)",
    fleetDetachingBtn: "Removing...",
    fleetDetachToastOk: "Removed from PlanLens (project files untouched): ",
    fleetDetachSelfStoppedToast:
      "Stopped this workspace's PlanLens server (project files untouched).",
    fleetDetachToastErr: "Failed to remove workspace: ",
    fleetWorkerWaitingBadge: "Paused · Waiting on you",
    fleetWorkerActiveBadge: "Active",
    fleetProgressSuffix: "accepted",
    fleetHasTryItTag: "Live Try-It",
    fleetDriftPillSuffix: "unplanned",
    fleetBackToFleetBtn: "← Fleet",
    newRequestBtn: "+ New",
    newRequestModalTitle: "Submit New Requirement",
    newRequestModalSubtitle:
      "Describe the expected outcome and pick which AI runner should execute it.",
    newRequestWorkspaceLabel: "Target Workspace",
    newRequestTitleLabel: "Requirement Title",
    newRequestTitlePlaceholder: "e.g., Support custom shortlink aliases",
    newRequestOutcomeLabel: "Expected Outcome / Acceptance Criteria",
    newRequestOutcomePlaceholder:
      "e.g., Custom alias returns 302; duplicate alias returns 409; provide a Try-It preset.",
    newRequestDependsLabel: "Attach after existing node(s)",
    newRequestDependsAutoHint: "Optional — auto-matched if blank.",
    newRequestRelationLabel: "Relationship Type",
    newRequestRelationAuto: "Auto-detect",
    newRequestRelationExtends: "Enhances",
    newRequestRelationDepends: "Depends on",
    newRequestRelationFixes: "Fixes",
    newRequestRelationParallel: "Parallel",
    newRequestRelationNotePlaceholder: "Optional edge label / rationale...",
    newRequestEdgePreviewPrefix: "Preview edge:",
    newRequestEdgePreviewParallel: "Independent parallel track (no forced incoming edge)",
    sharedFilesUpdatedNoticePrefix: "Shared files updated by newer node(s) (no re-signoff needed):",
    sharedFilesRegressionVerifyBtn: "Run regression verify",
    newRequestRunnerLabel: "Choose AI Runner",
    newRequestRunnerHint: "Add custom CLIs anytime in ~/.planlens/runners.json.",
    newRequestRunnerAvailable: "Detected",
    newRequestRunnerUnavailable: "Not installed",
    newRequestRunnerTerminalLive: "Live online",
    newRequestSubmitBtn: "Dispatch Requirement",
    newRequestSubmittingBtn: "Dispatching...",
    newRequestToastDispatched: "Requirement pushed to attached terminal:",
    newRequestToastQueued: "Requirement saved to inbox:",
    newRequestToastRunning: "Requirement started in background:",
    requestsStripTitle: "Requirements Queue",
    requestStatusQueued: "Queued",
    requestStatusDispatched: "Dispatched",
    requestStatusRunning: "Running",
    requestStatusDone: "Done",
    requestStatusFailed: "Failed",
    launchProjectBtn: "+ Project",
    launchModalTitle: "Start or Attach Project",
    launchModalSubtitle:
      "Attach any local directory or Orca worktree, spin up a new worktree, or initialize a fresh local repo.",
    launchTabOrcaAttach: "Attach Existing",
    launchTabOrcaNew: "New Orca Worktree",
    launchTabLocalNew: "New Local Folder",
    launchOrcaUnavailable:
      "Orca runtime not detected (optional). Attach any local project folder above or create a new local project.",
    launchLocalAttachTitle: "Attach Any Local Directory",
    launchLocalAttachDesc: "Works with any local Git repo or folder — no Orca required.",
    launchLocalAttachPlaceholder: "/path/to/your-project or ~/projects/my-app",
    launchLocalBrowseBtn: "Browse...",
    launchLocalBrowsingBtn: "Choosing...",
    launchLocalBrowseUnsupported:
      "Native folder picker is unavailable here — paste the directory path directly.",
    launchOrcaSectionTitle: "Orca Worktrees",
    launchOrcaNoWorktrees: "No matching Orca worktrees found.",
    launchOrcaSearchPlaceholder: "Filter by name, branch, or path...",
    launchOrcaAttachedBadge: "In Fleet",
    launchOrcaOpenExistingBtn: "Open →",
    launchOrcaAttachBtn: "Attach",
    launchOrcaAttachingBtn: "Starting...",
    launchRepoLabel: "Orca Repository",
    launchWorktreeNameLabel: "Worktree Name",
    launchWorktreeNamePlaceholder: "e.g., feat-billing-api",
    launchProjectTitleLabel: "Display Title",
    launchProjectGoalLabel: "Project Goal (optional)",
    launchProjectGoalPlaceholder: "What outcome should this workspace achieve?",
    launchInitialAgentLabel: "Launch Orca Agent (optional)",
    launchInitialAgentNone: "Do not launch yet",
    launchInitialPromptLabel: "Initial Prompt (optional)",
    launchInitialPromptPlaceholder: "First task for the Orca agent...",
    launchParentDirLabel: "Parent Directory",
    launchFolderNameLabel: "Folder Name",
    launchCreateSubmitBtn: "Create & Join Fleet",
    launchCreatingBtn: "Creating...",
    launchToastReady: "Workspace ready in fleet:",
    orcaTerminalsSuffix: "term",
    orcaFocusBtn: "Focus Orca",
    terminalCloseBtn: "Close terminal",
    terminalClosingBtn: "Closing...",
    terminalClosedBadge: "Terminal closed",
    terminalReapedToastPrefix: "Closed ",
    terminalReapedToastSuffix: " accepted Orca terminal(s)",
    terminalManualClosedToast: "Closed Orca terminal for this node.",
    terminalCloseFailedToast: "Failed to close terminal: ",
    orcaFocusedToast: "Focused workspace in Orca:",
    newRequestRunnerOrcaBadge: "Orca Managed",
    roughPreviewBannerTitle: "Rough auto-parsed preview",
    roughPreviewBannerDesc:
      "Parsed raw from docs/git without AI synthesis. Pick a runner to generate a clean plain-language DAG, lineage & Try-It cards.",
    roughPreviewSynthesizeBtn: "Polish with AI",
    roughPreviewSynthesizingBtn: "Dispatching...",
    roughPreviewToastOk: "Blueprint synthesis dispatched via",
    emptyDagTitle: "Workspace ready · Start step 1",
    emptyDagDesc:
      "Describe your first requirement in plain words, or let AI synthesize a DAG from your repo.",
    emptyDagNewReqBtn: "+ First Requirement",
    dispatchSectionTitle: "AI Execution & Dispatch",
    dispatchOpenBtn: "Dispatch to AI",
    dispatchRetryBtn: "Re-dispatch",
    dispatchSubmitBtn: "Dispatch Now",
    dispatchSubmittingBtn: "Dispatching...",
    dispatchExtraPlaceholder: "Optional extra instruction for the AI...",
    dispatchToastOk: "Dispatched to",
    runnerModelLabel: "Model",
    runnerModelDefaultOption: "Default (runner config)",
    runnerModelCustomOption: "Custom model ID...",
    runnerModelCustomPlaceholder: "Enter custom model ID, e.g. claude-sonnet-4-6 / o3",
    runnerModelHint: "Saved per runner",
    runnerModelDefaultBadge: "default",
    dispatchFeedbackBtn: "Dispatch Feedback to AI",
    dispatchOutputToggle: "Output log",
    timelineKindDispatch: "Dispatched",
    allAcceptedBannerTitle: "All milestones accepted",
    allAcceptedBannerBtn: "Open Delivery →",
    deliveryStageLabel: "⑤ Deliver",
    deliveryOpenBtn: "Deliver",
    deliveryModalTitle: "Delivery & Next Iteration",
    deliveryModalSubtitle:
      "Verify readiness, create a safe local commit, copy PR summary, or start the next round.",
    deliveryChecklistTitle: "Readiness Checklist",
    deliveryCheckAccepted: "Human Sign-off",
    deliveryCheckVerified: "Automated Verification",
    deliveryCheckBlockers: "Open Blockers",
    deliveryCheckBlockersClear: "0 blockers",
    deliveryCheckUncommitted: "Uncommitted Workspace Files",
    deliveryReadyBadge: "Ready to Deliver",
    deliveryNotReadyBadge: "Needs Attention",
    deliveryVerifyAllBtn: "Run All Verify",
    deliveryVerifyAllConfirmPrefix: "Run",
    deliveryVerifyAllConfirmSuffix: "declared blueprint command(s) sequentially?",
    deliveryVerifyAllRunningBtn: "Verifying...",
    deliveryVerifyAllDonePrefix: "Batch verify finished:",
    deliveryCommitSectionTitle: "Safe Local Commit",
    deliveryCommitSafetyBadge: "Local commit only — never auto-push or merge main",
    deliveryCommitMessageLabel: "Commit Message",
    deliveryCommitSubmitBtn: "Commit Locally",
    deliveryCommitSubmittingBtn: "Committing...",
    deliveryCommitCleanNote: "Working tree is clean (excluding .planlens/).",
    deliveryCommitToastOk: "Committed locally:",
    deliveryCopySummaryBtn: "Copy Delivery / PR Summary",
    deliveryCopySummaryToastOk: "Delivery summary copied",
    deliveryNextRoundBtn: "Start Next Iteration",
    deliveryNextRoundToastOk: "Rebased baseRef to HEAD for next round",
    deliveryMoreFilesSuffix: "more",
    themeSwitchToLight: "Switch to light paper theme",
    themeSwitchToDark: "Switch to obsidian studio theme",
    themeNameDark: "Obsidian Studio",
    themeNameLight: "Paper Light",
    cmdPaletteOpenLabel: "Search commands, nodes, workspaces",
    cmdPalettePlaceholder: "Jump to a node, workspace, or action...",
    cmdPaletteEmpty: "No matching nodes, workspaces, or commands.",
    cmdPaletteGroupActions: "Quick Actions",
    cmdPaletteGroupNodes: "Blueprint Nodes",
    cmdPaletteGroupWorkspaces: "Fleet Workspaces",
    cmdPaletteActionFleet: "Open Fleet Cockpit",
    cmdPaletteActionMap: "Open Blueprint Studio",
    cmdPaletteActionFocus: "Open Focus List",
    cmdPaletteActionTheme: "Toggle Studio / Light Theme",
    cmdPaletteActionLang: "Switch Language (EN / 中文)",
    cmdPaletteActionNewReq: "Submit New Requirement",
    cmdPaletteActionDelivery: "Open Delivery & Commit",
    cmdPaletteActionCopyPrompt: "Copy Agent Prompt",
    cmdPaletteActionNextAttention: "Jump to Next Attention Item",
    cmdPaletteHintNavigate: "Navigate",
    cmdPaletteHintSelect: "Open",
    cmdPaletteHintClose: "Close",
    canvasZoomIn: "Zoom in",
    canvasZoomOut: "Zoom out",
    canvasFitView: "Fit to view",
    canvasResetZoom: "Reset zoom to 100%",
    canvasLegendUpstream: "Upstream",
    canvasLegendDownstream: "Downstream",
    canvasLegendImpact: "Impact",
    canvasFilesChipSuffix: "files",
    canvasTryItChip: "Try",
    canvasPendingChipSuffix: "open",
    fleetKpiWorkspaces: "Active Workspaces",
    fleetKpiTerminalsSuffix: "live waiters",
    fleetKpiAttention: "Needs Attention",
    fleetKpiAttentionClear: "Clear queue",
    fleetKpiProgress: "Overall Acceptance",
    fleetKpiHealth: "Scope & Honesty",
    fleetKpiHealthClean: "Verified clean",
    fleetKpiHealthDriftSuffix: "drift",
    fleetKpiHealthWarningsSuffix: "warn",
    inspectorStatFiles: "Files changed",
    inspectorStatVerify: "Verification",
    inspectorStatLineage: "Lineage links",
    inspectorStatNotRun: "Not run",
    tryItCopyOutput: "Copy output",
    tryItCopiedOutput: "Copied",
    contextOpenBtn: "Context",
    contextModalTitle: "Project Context & Anti-Drift Center",
    contextModalSubtitle:
      "Pin invariants, track locked decisions, audit cross-node sync, and preview the 4-tier context pack injected into every AI run.",
    contextTabAudit: "Sync Audit",
    contextTabRules: "Rules & Baselines",
    contextTabPacket: "Context Pack",
    contextStatusSynced: "In Sync",
    contextStatusAttention: "Attention",
    contextStatusDrifted: "Drifted",
    contextRevLabel: "Rev",
    contextPackSyncedBadge: "Synced to disk",
    contextPackUnsyncedBadge: "Needs sync",
    contextKpiScore: "Health Score",
    contextKpiInvariants: "Pinned Invariants",
    contextKpiDecisions: "Locked Decisions",
    contextKpiTokens: "Packet Tokens",
    contextLayersTitle: "How PlanLens Prevents Hallucination & Forgetting",
    contextLayer1Title: "Tier 1 · Pinned Memory",
    contextLayer1Desc: "Goal, invariants, and locked decisions from review.json are never dropped.",
    contextLayer2Title: "Tier 2 · Upstream & Siblings",
    contextLayer2Desc: "Direct upstream contracts plus active rework or unfilled sibling warnings.",
    contextLayer3Title: "Tier 3 · Compact Global Map",
    contextLayer3Desc: "Accepted milestones compacted first whenever token budget is tight.",
    contextLayer4Title: "Tier 4 · Guardrails",
    contextLayer4Desc: "Explicit rules to re-verify touched baselines and rewire bad edges.",
    contextIssuesTitle: "Consistency & Drift Audit",
    contextIssuesClear: "All baselines, invariants, and active dispatches are in sync.",
    contextActiveDispatchesTitle: "Active Dispatches Sync",
    contextActiveOutdatedBadge: "Outdated rev",
    contextActiveEmpty: "No unfinished work items right now.",
    contextJumpToNodeBtn: "Open node",
    contextSeverityHigh: "High",
    contextSeverityMedium: "Medium",
    contextSeverityLow: "Low",
    contextInvariantsTitle: "Project Invariants (Hard Rules)",
    contextInvariantsEmpty:
      "No invariants yet. Add 2–5 core rules so every AI session follows the same playbook.",
    contextInvariantTitlePlaceholder: "Rule title (e.g., Localhost only)",
    contextInvariantRulePlaceholder: "Concrete rule AI must follow across all requirements...",
    contextInvariantAddBtn: "Add Rule",
    contextInvariantDeleteBtn: "Remove",
    contextInvariantScopePlaceholder:
      "Optional path globs (comma-separated, e.g. ui/src/**; blank = global)",
    contextInvariantScopeGlobalBadge: "Global",
    contextInvariantScopeScopedPrefix: "Scope: ",
    contextDecisionSettledBadge: "Settled",
    contextDecisionPromotedBadge: "Promoted",
    contextDecisionPromoteBtn: "Promote to rule",
    contextDecisionPromotedToast: "Added to draft rules — click Save to apply.",
    contextInvariantEnabled: "Enabled",
    contextInvariantDisabled: "Disabled",
    contextCatArchitecture: "Architecture",
    contextCatProduct: "Product",
    contextCatUi: "UI System",
    contextCatQuality: "Quality",
    contextCatBoundary: "Boundary",
    contextSettingsTitle: "Dispatch Injection & Drift Policy",
    contextAutoInjectLabel: "Auto-inject compiled Context Pack on every dispatch",
    contextTokenBudgetLabel: "Context Token Budget",
    contextDriftPolicyLabel: "When high-risk context drift exists",
    contextDriftPolicyWarn: "Warn only (allow dispatch)",
    contextDriftPolicyBlock: "Block new dispatch until resolved",
    contextSaveBtn: "Save Rules & Policy",
    contextSavingBtn: "Saving...",
    contextSavedToast: "Context rules saved and synced",
    contextLockedDecisionsTitle: "Locked Boss Decisions (ADR)",
    contextLockedDecisionsEmpty: "No locked decisions in review.json yet.",
    contextAcceptedContractsTitle: "Accepted Milestone Contracts",
    contextAcceptedContractsEmpty: "No accepted milestones yet.",
    contextContractFreshBadge: "Fresh",
    contextContractStaleBadge: "Stale",
    contextTargetLabel: "Preview Target",
    contextTargetGlobal: "Global / New Requirement",
    contextTruncatedBadge: "Budget compacted",
    contextSyncBtn: "Sync context-pack.md",
    contextSyncingBtn: "Syncing...",
    contextSyncedToast: "Synced .planlens/context-pack.md",
    contextCopyBtn: "Copy Context Pack",
    contextCopiedToast: "Context pack copied",
    contextReadonlyNote: "Editing and syncing rules are disabled in demo or read-only mode.",
    newReqContextBannerTitle: "Auto-Injected Context",
    newReqContextRulesSuffix: "rules",
    newReqContextDecisionsSuffix: "ADR",
    newReqContextBaselinesSuffix: "baselines",
    newReqContextDriftWarn:
      "High-risk context drift detected — resolve rework or stale baselines before stacking more work.",
    newReqContextForceCheckbox: "I understand the drift risk and force dispatch anyway",
    contextStaleServerError:
      "The running PlanLens server is from an older build and does not support /api/context yet. Restart the server process and refresh this page.",
  },
  zh: {
    pageTitle: "planlens — 可视化蓝图与验真工作台",
    languageSwitcherLabel: "选择界面语言",
    loadingWorkbench: "正在加载 planlens 工作台...",
    unableToLoadTitle: "无法加载工作台状态",
    noStateReturned: "/api/state 未返回有效状态。",
    failedToLoadState: "加载工作台状态失败",
    retry: "重试",
    demoBadge: "演示",
    readonlyBadge: "只读",
    detachedHead: "(游离 HEAD)",
    baseRefLiteralWarning: 'baseRef 为字面量 "HEAD"；已提交的修改可能不会出现在 diff 中。',
    verifiedSuffix: "已验真",
    scopeDriftLabel: "范围漂移",
    sseLive: "实时同步",
    sseConnecting: "连接中",
    sseReconnecting: "重连中",
    sseStreamTitlePrefix: "实时事件流",
    unsavedChanges: "有未保存修改",
    copyAgentPromptCta: "复制 Agent 反馈提示词",
    saveAndCopyPromptCta: "保存评审并复制 Agent 提示词",
    dismissNotification: "关闭通知",
    toastCopiedReadonly: "已复制 Agent 提示词（只读模式）",
    toastSavedAndCopied: "已保存评审并复制 Agent 提示词",
    toastSavedWithDialog: "已保存评审，请在弹窗中手动复制提示词",
    toastSaveFailed: "保存评审失败",
    toastVerifiedPrefix: "已运行验证",
    toastVerifyExitLabel: "退出码",
    toastVerifyFailed: "验证执行失败",
    toastDiffLoadFailed: "加载 diff 失败",
    verifyModalTitle: "确认执行验证命令",
    verifyModalDescPrefix: "PlanLens 将在当前工作区执行节点 ",
    verifyModalDescSuffix: " 中声明的命令。同一会话内每条唯一命令仅需确认一次。",
    verifyModalCloseLabel: "关闭确认弹窗",
    verifyModalExactCmd: "完整命令",
    cancel: "取消",
    runCommand: "执行命令",
    driftModalCloseLabel: "关闭 diff 预览",
    loadingDiff: "正在加载 diff...",
    couldNotLoadDiffPrefix: "无法加载 diff：",
    copyModalTitle: "复制 Agent 反馈提示词",
    copyModalDescPrefix: "当前环境无法自动访问剪贴板。请按 ",
    copyModalDescSuffix: " 复制下方结构化 Markdown 提示词。",
    copyModalCloseLabel: "关闭复制弹窗",
    done: "完成",
    statusVerified: "已验真",
    statusUnverified: "待验证",
    statusInProgress: "施工中",
    statusNotStarted: "未开始",
    statusFailed: "失败/偏离",
    blueprintFlowTitle: "蓝图流程",
    nodeSingular: "个节点",
    nodePlural: "个节点",
    noBlueprintNodesTitle: "暂无已加载的蓝图节点",
    noBlueprintNodesDescBefore: "请创建 ",
    noBlueprintNodesDescMiddle: "，或使用 ",
    noBlueprintNodesDescAfter: " 启动内置示例。",
    pendingBadgeSuffix: "待确认",
    pendingTooltipSuffix: "项隐含假设待人工确认",
    warningsTooltipSuffix: "项诚信扫描告警",
    staleBadge: "证据过期",
    staleTooltip: "相关文件在最近一次验证后发生过修改",
    scopeDriftFileSingular: "个文件",
    scopeDriftFilePlural: "个文件",
    scopeDriftOutsideSuffix: "超出蓝图范围",
    clickToPreviewDiff: "点击预览 diff",
    projectEvidenceTitle: "项目级验证证据",
    exitCodePrefix: "退出码",
    noOutputCaptured: "（无输出）",
    noDiffLines: "该文件暂无可显示的 unified diff 内容。",
    riskHigh: "高风险",
    riskMedium: "中风险",
    riskLow: "低风险",
    fileStatusAdded: "新增",
    fileStatusDeleted: "删除",
    fileStatusUntracked: "未跟踪",
    fileStatusModified: "修改",
    assumptionStaleTooltip: "该假设陈述在你上次评审后已发生变更",
    assumptionStaleBadge: "已过期",
    assumptionUnsavedBadge: "未保存",
    decisionApproved: "已批准",
    decisionOverridden: "已改选",
    decisionRejected: "已驳回",
    recommendedPrefix: "推荐方案：",
    actionApprove: "批准",
    actionOverride: "改选方案",
    actionReject: "驳回",
    selectReplacementOption: "请选择替代方案：",
    specifyOverrideChoice: "请输入替代方案：",
    recommendedTag: "推荐",
    enterPreferredBehavior: "输入你期望的实现方式...",
    noteLabelPrefix: "假设备注",
    notePlaceholderActive: "可选：给 Agent 的补充说明或约束...",
    notePlaceholderInactive: "先选择批准、改选方案或驳回后再添加备注",
    emptyInspectorTitle: "请选择一个蓝图节点",
    emptyInspectorDesc:
      "点击左侧蓝图流程中的任意节点，查看其意图说明、隐含假设、真实 diff 与验证证据。",
    verifyDisabledDemo: "演示模式下已禁用命令执行",
    verifyDisabledReadonly: "只读模式下已禁用命令执行",
    verifyDisabledNoCmd: "该节点未声明 verifyCmd",
    section1Subtitle: "1 · 意图说明与具体示例",
    inputBefore: "输入 / 变更前",
    outputAfter: "输出 / 变更后",
    section2Title: "隐含假设与人工决策",
    section2Subtitle: "2 · 人工评审闸门",
    noAssumptionsDeclared: "该节点未声明显式假设。",
    generalNotesLabel: "全局评审备注（会写入评审文件并附带在复制的提示词中）",
    generalNotesPlaceholder: "填写跨节点的全局反馈或约束条件...",
    section3Title: "确定性现实核查",
    section3Subtitle: "3 · Git Diff、诚信扫描与验证证据",
    matchedGitFilesTitle: "已匹配的 Git 变更文件",
    matchedCountSuffix: "个匹配",
    noMatchedFiles: "当前没有变更文件匹配该节点的 expectedFiles 规则。",
    unmatchedExpectedPrefix: "尚未匹配：",
    honestyScanTitle: "诚信扫描",
    zeroWarnings: "0 告警",
    warningSingularSuffix: "项告警",
    warningPluralSuffix: "项告警",
    honestyCleanMessage:
      "非测试代码新增行中未发现 TODO / FIXME / PLACEHOLDER / mock / stub 等占位标记。", // planlens-ignore
    latestEvidenceTitle: "最新验证证据",
    runningVerify: "运行中...",
    runVerifyCmd: "运行 verifyCmd",
    verifyRequestFailedPrefix: "验证请求失败：",
    noVerificationRunYet: "该节点尚未记录任何验证运行结果。",
    staleEvidenceBadge: "证据已过期",
    promptHeaderPrefix: "# PlanLens 评审反馈：",
    promptBlueprintVersion: "蓝图版本：",
    promptOverallStatus: "整体状态：",
    promptBranch: "分支：",
    promptBaseRef: "基准引用：",
    promptHead: "HEAD：",
    promptGitWarning: "Git 告警：",
    promptProgress: "当前进度：",
    promptVerifiedWord: "已验真",
    promptFailedWord: "失败/偏离",
    promptWarningsWord: "项诚信告警",
    promptScopeDriftWord: "个范围漂移文件",
    promptDecisionsTitle: "## 评审决策",
    promptNoOverridesWithApprovedPrefix: "- 无改选或驳回（已批准 ",
    promptNoOverridesWithApprovedSuffix: " 项假设）。",
    promptNoDecisionsYet: "- 暂未记录任何假设决策。",
    promptOverridesTitle: "### 改选方案",
    promptRejectionsTitle: "### 已驳回",
    promptNotePrefix: "备注：",
    promptOtherApprovedPrefix: "- （另有 ",
    promptOtherApprovedSuffix: " 项假设已批准。）",
    promptNotesOnApprovedTitle: "## 已批准假设的附加备注",
    promptScopeDriftTitle: "## 范围漂移（超出蓝图的文件）",
    promptScopeDriftHint:
      "请说明这些超出蓝图范围的修改原因，回滚非预期改动，或更新 `.planlens/blueprint.json`。",
    promptHonestyWarningsTitle: "## 诚信扫描告警",
    promptMoreFindingsPrefix: "...另有 ",
    promptMoreFindingsSuffix: " 项",
    promptFailedNodesTitle: "## 验证失败的节点",
    promptUnknownExit: "未知",
    promptGeneralNotesTitle: "## 全局备注",
    unknownError: "未知错误",
    terminalWaitingPrefix: "终端等待审批 (",
    terminalWaitingSuffix: ")",
    terminalReady: "本地终端直连",
    terminalStatusTooltipActive: "已有 `planlens wait` 终端监听器在线，点击确认后将立即直达终端。",
    terminalStatusTooltipIdle:
      "点击确认后将自动写入 .planlens/review-feedback.md 并实时推送至 `planlens open` / `planlens wait`。",
    confirmSendToTerminalCta: "确认并回传终端",
    sendingToTerminal: "回传中...",
    copyOnlyCta: "复制",
    toastDeliveredToWaitersPrefix: "已确认并实时回传至 ",
    toastDeliveredToWaitersSuffix: " 个等待中的终端",
    toastConfirmedSavedPrefix: "已确认并写入反馈文件：",
    toastConfirmedDemo: "演示模式已确认（不写磁盘，事件已推送至在线终端）",
    toastPromptCopied: "已复制 Agent 提示词",
    activityStreamTitle: "实时动态流",
    activityEmpty: "正在监听工作区文件变动、验证日志与终端连接...",
    activityCollapse: "收起",
    activityExpand: "展开",
    activityKindFileChanged: "文件变动",
    activityKindBlueprintUpdated: "蓝图更新",
    activityKindReviewSaved: "已保存",
    activityKindReviewSubmitted: "评审回传",
    activityKindVerifyStart: "开始验证",
    activityKindVerifyDone: "验证完成",
    activityKindTerminalConnected: "终端上线",
    activityKindTerminalDisconnected: "终端离线",
    activityKindAgentNote: "Agent 进度",
    liveStreamBadge: "实时输出",
    liveStreamWaiting: "正在执行命令，等待输出流...",
    sourceBlueprintJson: "JSON 蓝图",
    sourceAutoPlan: "零 Token · 自动解析 Plan",
    sourceGitAuto: "零 Token · Git 自动聚合",
    scopeBaselineLabel: "对比基准：",
    scopeAcceptBtn: "纳入",
    scopeAcceptTitle: "将该文件纳入当前选中节点的 expectedFiles 范围",
    scopeRebaseBtn: "推进基准到 HEAD",
    scopeRebaseTitle: "将蓝图 baseRef 推进到当前 HEAD 提交",
    toastScopeAcceptedPrefix: "已纳入蓝图：",
    toastScopeRebasedPrefix: "已将对比基准推进至 ",
    toastScopeActionFailed: "范围操作失败",
    humanNeedsDecision: "① 写前拍板",
    humanReviewWithDecision: "③ 待验 · 含假设",
    humanNeedsRework: "② 打回返工",
    humanBlockedUpstream: "⏸ 待上游返工",
    humanInProgress: "② AI 开发中",
    humanReadyForReview: "③ 做完待验",
    humanAccepted: "✓ 已验收",
    humanWaiting: "○ 未开始",
    lifecycleStagePlan: "① 写前拍板",
    lifecycleStageBuild: "② 开发/返工",
    lifecycleStageVerify: "③ 做完待验",
    lifecycleStageDone: "✓ 已验收",
    lifecycleStageWaiting: "○ 未开始",
    lifecycleLayerLabel: "阶段",
    lifecycleBarTooltip: "节点生命周期：① 定方案 → ② 开发 → ③ 验收",
    blueprintGoalPrefix: "总目标：",
    dagUpstreamBadge: "↑ 上游",
    dagDownstreamBadge: "↓ 下游",
    lineageCardTitle: "来龙去脉与推进记录",
    lineageOriginLabel: "节点由来",
    lineageOriginKindGoal: "源自总目标",
    lineageOriginKindDecision: "拍板衍生",
    lineageOriginKindRequirement: "需求拆解",
    lineageOriginKindDependency: "依赖前置",
    lineageOriginFallbackGoal: "根据项目总目标拆解",
    lineageUpstreamLabel: "前置输入",
    lineageUpstreamNone: "起点模块（无前置依赖，项目第一步）",
    lineageDownstreamLabel: "完成后解锁",
    lineageDownstreamNone: "终点交付模块",
    lineageTimelineLabel: "推进时间线",
    timelineKindOrigin: "立项拆解",
    timelineKindDecision: "拍板方案",
    timelineKindCode: "代码落地",
    timelineKindVerifyPass: "测试通过",
    timelineKindVerifyFail: "测试失败",
    timelineKindRework: "打回返工",
    timelineKindAccepted: "验收通过",
    saveFeedbackCta: "保存评审反馈",
    copyToAgentBtn: "复制给 Agent",
    diffWrapLines: "自动换行",
    proofVerifiedEvidence: "实测绑定",
    proofSourceExists: "AI 声明 · 源码定位已核验",
    proofUnverifiedClaim: "AI 声明（未核验）",
    staleSignoffBanner: "上次验收后代码已变动或检查未通过，已自动退回待核验。",
    signoffReacceptBtn: "重新确认没问题",
    staleSignoffRunVerifyBtn: "运行验证",
    staleSignoffNeedVerifyHint:
      "上次验证后代码已变动，请先点「运行验证」通过，再点「重新确认没问题」并保存。",
    staleSignoffNeedReacceptHint:
      "验证已通过，但代码晚于上次验收；点「重新确认没问题」并点右上角「保存反馈」即可恢复已验收。",
    staleSignoffFailedHint: "自动化验证未通过或存在诚实告警，请先修复并重新运行验证。",
    iterationDeliveredBadge: "已交付",
    iterationExpandBtn: "展开",
    iterationCollapseBtn: "折叠",
    iterationNodesCountSuffix: " 个能力",
    iterationArchiveBtn: "封存已验收",
    iterationArchivingBtn: "封存中...",
    iterationArchivedToastPrefix: "已封存本轮交付：",
    iterationFoldAllBtn: "折叠历史迭代",
    autoReverifiedNotice: "代码变动后已自动复验通过，保持已验收。",
    autoReverifyPendingNotice: "代码已变动，后台正在自动重跑验证...",
    reworkedHealedNotePrefix: "上次打回原因（复验已通过）：",
    reworkSourceBadge: "源头",
    overrideSelectedNote: "已改选方案（待保存）",
    verifyFilterWarningLabel: "验证命令包含过滤参数，可能跳过了部分测试",
    reworkDetailSignoffPrefix: "人工打回返工",
    reworkDetailSignoffEmpty: "已人工打回返工",
    reworkDetailOverridePrefix: "改选方案",
    reworkDetailRejectPrefix: "已驳回假设",
    reworkDetailUpstreamPrefix: "因上游「",
    reworkDetailUpstreamSuffix: "」需返工",
    scenarioPlayingBadge: "播放中",
    fleetLabel: "舰队",
    fleetActiveTitle: "活跃工作区",
    fleetCurrentBadge: "当前",
    fleetNeedsAttentionSuffix: "待处理",
    fleetQuietSection: "静默运行中",
    fleetNotifyToggle: "提醒",
    fleetNotifyActive: "仅异常提醒",
    fleetNotifyTitle: "页面在后台且出现新待拍板/异常时发送系统通知",
    fleetFlaggedToastPrefix: "已标出需返工步骤：",
    tryItTitle: "现场试跑（无需看代码）",
    tryItPresetsLabel: "预设场景",
    tryItInputLabel: "输入参数",
    tryItRunBtn: "试跑一次",
    tryItRunningBtn: "试跑中...",
    tryItExpectedHintPrefix: "预期提示：",
    tryItActualOutputLabel: "实测输出",
    tryItNoOutput: "（无输出）",
    tryItDisabledHint: "演示或只读模式下已禁用现场试跑",
    tryItTimedOut: "执行超时（15s）",
    flagStepBtn: "这一步结果不对",
    flagStepPlaceholder: "用大白话写下你期望这一步产出什么结果...",
    flagStepSubmitBtn: "记为返工",
    attentionQueueLabel: "待你处理",
    attentionAllClear: "全部处理完",
    attentionNextBtn: "下一项",
    scenarioBarTitle: "场景推演",
    scenarioKindHappy: "正常流",
    scenarioKindEdge: "边界",
    scenarioKindFailure: "返工/异常",
    scenarioPrev: "上一步",
    scenarioNext: "下一步",
    scenarioPlay: "自动播放",
    scenarioPause: "暂停",
    scenarioExit: "退出",
    scenarioInput: "输入",
    scenarioRule: "核心判断规则",
    scenarioOutput: "产出结果",
    scenarioStepPrefix: "步骤",
    impactedBadge: "受影响",
    consequencePreviewTitle: "方案后果推演",
    consequenceBefore: "变更前 / 默认",
    consequenceAfter: "选择此项后的实际结果",
    consequencePros: "收益",
    consequenceCons: "代价 / 风险",
    consequenceAffectedNodes: "受影响节点：",
    consequenceExtraFiles: "额外改动：",
    consequenceUseOption: "采用此项",
    signoffAcceptedBtn: "没问题",
    signoffReworkBtn: "打回重做",
    signoffReworkPlaceholder: "填写需要怎么改（下游依赖节点会自动标为需返工）...",
    signoffDownstreamWarning: "下游联动节点：",
    signoffReworkReasonsTitle: "需返工原因（含下游联动）",
    signoffClearBtn: "撤销",
    ciPassLabel: "检查✓",
    ciFailLabel: "检查✗",
    ciNoneLabel: "检查—",
    behaviorDeltasTitle: "行为变化清单",
    behaviorProofsTitle: "真实效果回放",
    behaviorProofBefore: "变更前",
    behaviorProofAfter: "变更后 / 实际结果",
    drawerCodeDiffsTitle: "底层代码 Diff",
    drawerCiChecksTitle: "技术检查与测试日志（CI）",
    drawerExpand: "展开",
    drawerCollapse: "收起",
    viewTabFocus: "待办聚焦",
    viewTabMap: "依赖关系图",
    focusNeedsYouTitle: "需要你处理",
    focusOtherStepsTitle: "其他进度",
    focusDriftNotice: "个计划外文件改动",
    focusDriftInspectBtn: "查看",
    techDetailsDrawerTitle: "查看技术细节（文件、代码 Diff、测试与备注）",
    outcomesTitle: "实际效果",
    nextAttentionItemBtn: "下一项 →",
    scopeDriftModalTitle: "计划外的文件改动",
    scopeDriftAcceptIntoNode: "纳入当前项",
    scopeDriftAllFilesLabel: "文件列表",
    scopeDriftExplainLoading: "正在分析该文件的改动来源与理由...",
    scopeDriftCausedByLabel: "由什么改动导致",
    scopeDriftReasonLabel: "本文件改动理由",
    scopeDriftHighlightsLabel: "关键变更点",
    scopeDriftReferencedByLabel: "被哪些文件引用",
    scopeDriftRelatedCommitsLabel: "关联提交",
    scopeDriftSuggestedNodeLabel: "建议归属节点",
    scopeDriftTargetNodeLabel: "纳入到节点",
    scopeDriftAcceptTargetBtn: "纳入选定节点",
    scopeDriftShowRawDiffBtn: "展开代码 Diff",
    scopeDriftHideRawDiffBtn: "收起代码 Diff",
    saveFeedbackShortCta: "保存反馈",
    copyFeedbackLink: "复制提示词",
    mapTitle: "依赖关系图",
    mapSubtitle: "查看各事项之间的上下游影响",
    viewTabFleet: "舰队总览",
    fleetCockpitTitle: "AI 兵团状态",
    fleetCockpitSubtitle: "点击任意工作区即可在当前页切入它的依赖图与试跑台",
    fleetQueueTitle: "跨项目统一待办",
    fleetQueueSubtitle: "汇总所有后台 AI 窗口中需要你拍板、返工或验收的事项",
    fleetQueueEmpty: "全部 AI 工人都在静默推进或已验收，当前无需你介入。",
    fleetOpenItemBtn: "去处理 →",
    fleetOpenWorkspaceBtn: "看全景图 →",
    fleetDetachBtn: "移出",
    fleetDetachConfirmBtn: "确认移出",
    fleetDetachCancelBtn: "取消",
    fleetDetachTitle: "从 PlanLens 移出（仅停止本地服务，不删除任何项目代码）",
    fleetDetachingBtn: "移出中...",
    fleetDetachToastOk: "已从 PlanLens 移出（未删除项目代码）：",
    fleetDetachSelfStoppedToast: "已停止当前工作区的 PlanLens 服务（未删除项目代码）。",
    fleetDetachToastErr: "移出工作区失败：",
    fleetWorkerWaitingBadge: "终端挂起等你",
    fleetWorkerActiveBadge: "运行中",
    fleetProgressSuffix: "已验收",
    fleetHasTryItTag: "可现场试跑",
    fleetDriftPillSuffix: "计划外改动",
    fleetBackToFleetBtn: "← 舰队",
    newRequestBtn: "+ 新需求",
    newRequestModalTitle: "提新需求（面向结果）",
    newRequestModalSubtitle: "描述你期望看到的结果，并自由选择由哪个 AI 执行器接单。",
    newRequestWorkspaceLabel: "目标项目",
    newRequestTitleLabel: "需求标题",
    newRequestTitlePlaceholder: "例如：支持自定义短码别名",
    newRequestOutcomeLabel: "期望结果 / 验收标准",
    newRequestOutcomePlaceholder:
      "例如：自定义别名访问正常 302 跳转；重复别名返回 409；附带现场试跑预设。",
    newRequestDependsLabel: "挂在哪些已有节点之后（可选）",
    newRequestDependsAutoHint: "不选则按语义自动匹配关联节点。",
    newRequestRelationLabel: "与已有节点的关系",
    newRequestRelationAuto: "智能判断",
    newRequestRelationExtends: "功能增强",
    newRequestRelationDepends: "前置依赖",
    newRequestRelationFixes: "问题修复",
    newRequestRelationParallel: "独立并行",
    newRequestRelationNotePlaceholder: "可选：简短连线说明（如：样式优化）...",
    newRequestEdgePreviewPrefix: "预计连线：",
    newRequestEdgePreviewParallel: "独立并行节点（不强制挂接旧节点）",
    sharedFilesUpdatedNoticePrefix: "共享文件已由后续节点更新（已免重复人工验收）：",
    sharedFilesRegressionVerifyBtn: "跑一次回归验证",
    newRequestRunnerLabel: "选择执行 AI",
    newRequestRunnerHint: "可随时在 ~/.planlens/runners.json 中新增自定义 CLI。",
    newRequestRunnerAvailable: "已检测",
    newRequestRunnerUnavailable: "未安装",
    newRequestRunnerTerminalLive: "实时在线",
    newRequestSubmitBtn: "提交并派单",
    newRequestSubmittingBtn: "派单中...",
    newRequestToastDispatched: "已实时推送给在线终端：",
    newRequestToastQueued: "已存入需求箱：",
    newRequestToastRunning: "已在后台拉起执行：",
    requestsStripTitle: "需求队列",
    requestStatusQueued: "待接单",
    requestStatusDispatched: "已推送",
    requestStatusRunning: "执行中",
    requestStatusDone: "已完成",
    requestStatusFailed: "执行失败",
    launchProjectBtn: "+ 启动项目",
    launchModalTitle: "启动 / 接入项目",
    launchModalSubtitle:
      "接入任意本地项目目录或 Orca 工作区、新建 Orca Worktree，或创建全新本地空项目并入舰队。",
    launchTabOrcaAttach: "接入已有项目",
    launchTabOrcaNew: "新建 Orca Worktree",
    launchTabLocalNew: "新建本地空项目",
    launchOrcaUnavailable:
      "未检测到运行中的 Orca（可选），可直接在上方接入任意本地目录，或切换到「新建本地空项目」。",
    launchLocalAttachTitle: "接入任意本地目录",
    launchLocalAttachDesc: "支持任意本地 Git 仓库或文件夹，无需安装 Orca。",
    launchLocalAttachPlaceholder: "/path/to/your-project 或 ~/projects/my-app",
    launchLocalBrowseBtn: "选择目录",
    launchLocalBrowsingBtn: "选择中...",
    launchLocalBrowseUnsupported: "当前环境无法打开系统目录选择框，请直接粘贴项目绝对路径。",
    launchOrcaSectionTitle: "Orca 工作区（快捷接入）",
    launchOrcaNoWorktrees: "没有匹配的 Orca 工作区。",
    launchOrcaSearchPlaceholder: "按名称、分支或路径搜索...",
    launchOrcaAttachedBadge: "已接入",
    launchOrcaOpenExistingBtn: "打开 →",
    launchOrcaAttachBtn: "接入舰队",
    launchOrcaAttachingBtn: "启动中...",
    launchRepoLabel: "Orca 仓库",
    launchWorktreeNameLabel: "Worktree 名称",
    launchWorktreeNamePlaceholder: "例如：feat-billing-api",
    launchProjectTitleLabel: "显示名称",
    launchProjectGoalLabel: "项目目标（可选）",
    launchProjectGoalPlaceholder: "这个工作区要完成什么最终结果？",
    launchInitialAgentLabel: "同时在 Orca 启动 AI（可选）",
    launchInitialAgentNone: "暂不启动",
    launchInitialPromptLabel: "首条任务指令（可选）",
    launchInitialPromptPlaceholder: "派给 Orca Agent 的第一句话...",
    launchParentDirLabel: "父目录路径",
    launchFolderNameLabel: "新文件夹名",
    launchCreateSubmitBtn: "创建并接入舰队",
    launchCreatingBtn: "创建中...",
    launchToastReady: "项目已接入舰队：",
    orcaTerminalsSuffix: "终端",
    orcaFocusBtn: "聚焦 Orca",
    terminalCloseBtn: "关闭终端",
    terminalClosingBtn: "关闭中...",
    terminalClosedBadge: "终端已自动回收",
    terminalReapedToastPrefix: "已自动回收 ",
    terminalReapedToastSuffix: " 个已验收需求的 Orca 终端",
    terminalManualClosedToast: "已关闭该节点关联的 Orca 终端。",
    terminalCloseFailedToast: "关闭终端失败：",
    orcaFocusedToast: "已在 Orca 聚焦工作区：",
    newRequestRunnerOrcaBadge: "Orca 托管",
    roughPreviewBannerTitle: "当前为粗解析预览",
    roughPreviewBannerDesc:
      "仅按文档/Git 粗拆，缺少白话说明、真实依赖与试跑台。可一键让 AI 整理成清晰蓝图：",
    roughPreviewSynthesizeBtn: "AI 整理蓝图",
    roughPreviewSynthesizingBtn: "派单中...",
    roughPreviewToastOk: "已派发蓝图整理任务：",
    emptyDagTitle: "项目已就绪 · 开始第一步",
    emptyDagDesc: "用大白话提第一个需求，或让 AI 通读仓库自动生成白话蓝图。",
    emptyDagNewReqBtn: "+ 提第一个需求",
    dispatchSectionTitle: "AI 执行与派单",
    dispatchOpenBtn: "派发 AI 执行",
    dispatchRetryBtn: "换 AI 重试",
    dispatchSubmitBtn: "立即派发",
    dispatchSubmittingBtn: "派单中...",
    dispatchExtraPlaceholder: "补充指令（可选）...",
    dispatchToastOk: "已派发给：",
    runnerModelLabel: "执行模型",
    runnerModelDefaultOption: "默认模型（沿用终端配置）",
    runnerModelCustomOption: "自定义模型 ID...",
    runnerModelCustomPlaceholder: "输入自定义模型 ID，如 claude-sonnet-4-6 / o3",
    runnerModelHint: "按每个终端独立记忆",
    runnerModelDefaultBadge: "默认",
    dispatchFeedbackBtn: "一键派发给 AI",
    dispatchOutputToggle: "执行日志",
    timelineKindDispatch: "已派单",
    allAcceptedBannerTitle: "全部节点已验收",
    allAcceptedBannerBtn: "进入交付收尾 →",
    deliveryStageLabel: "⑤ 交付",
    deliveryOpenBtn: "交付收尾",
    deliveryModalTitle: "交付收尾与下一轮迭代",
    deliveryModalSubtitle: "核验交付就绪状态、本地安全提交代码、复制 PR/交付说明或开启下一轮开发。",
    deliveryChecklistTitle: "交付就绪体检",
    deliveryCheckAccepted: "人工验收进度",
    deliveryCheckVerified: "自动化验证通过",
    deliveryCheckBlockers: "遗留阻塞项",
    deliveryCheckBlockersClear: "0 阻塞项",
    deliveryCheckUncommitted: "工作区待提交改动",
    deliveryReadyBadge: "就绪可交付",
    deliveryNotReadyBadge: "待收尾项",
    deliveryVerifyAllBtn: "一键全量验证",
    deliveryVerifyAllConfirmPrefix: "将依次运行",
    deliveryVerifyAllConfirmSuffix: "条蓝图验证命令，是否继续？",
    deliveryVerifyAllRunningBtn: "全量验证中...",
    deliveryVerifyAllDonePrefix: "批量验证完成：",
    deliveryCommitSectionTitle: "本地安全提交",
    deliveryCommitSafetyBadge: "仅本地 Commit，绝不自动 Push / 合并 main",
    deliveryCommitMessageLabel: "提交说明 (Commit Message)",
    deliveryCommitSubmitBtn: "本地提交代码",
    deliveryCommitSubmittingBtn: "提交中...",
    deliveryCommitCleanNote: "工作区干净，暂无未提交代码（已排除 .planlens/）。",
    deliveryCommitToastOk: "本地提交成功：",
    deliveryCopySummaryBtn: "复制交付 / PR 说明",
    deliveryCopySummaryToastOk: "已复制交付说明",
    deliveryNextRoundBtn: "开启下一轮迭代",
    deliveryNextRoundToastOk: "已推进基准到最新提交，开启下一轮迭代",
    deliveryMoreFilesSuffix: "个文件",
    themeSwitchToLight: "切换为浅色纸感主题",
    themeSwitchToDark: "切换为曜石工作室暗色主题",
    themeNameDark: "曜石暗色",
    themeNameLight: "纸感浅色",
    cmdPaletteOpenLabel: "搜索命令、节点或项目",
    cmdPalettePlaceholder: "快速跳转节点、项目或执行操作...",
    cmdPaletteEmpty: "未找到匹配的节点、项目或命令。",
    cmdPaletteGroupActions: "快捷操作",
    cmdPaletteGroupNodes: "蓝图节点",
    cmdPaletteGroupWorkspaces: "舰队工作区",
    cmdPaletteActionFleet: "切换到舰队总览",
    cmdPaletteActionMap: "切换到蓝图依赖图",
    cmdPaletteActionFocus: "切换到待办聚焦",
    cmdPaletteActionTheme: "切换暗色工作室 / 浅色纸感",
    cmdPaletteActionLang: "切换界面语言（中文 / EN）",
    cmdPaletteActionNewReq: "提新需求并派单",
    cmdPaletteActionDelivery: "打开交付收尾面板",
    cmdPaletteActionCopyPrompt: "复制 Agent 反馈提示词",
    cmdPaletteActionNextAttention: "跳到下一项待处理",
    cmdPaletteHintNavigate: "选择",
    cmdPaletteHintSelect: "打开",
    cmdPaletteHintClose: "关闭",
    canvasZoomIn: "放大画布",
    canvasZoomOut: "缩小画布",
    canvasFitView: "自适应居中",
    canvasResetZoom: "重置为 100%",
    canvasLegendUpstream: "上游依赖",
    canvasLegendDownstream: "下游解锁",
    canvasLegendImpact: "波及范围",
    canvasFilesChipSuffix: "文件",
    canvasTryItChip: "试跑",
    canvasPendingChipSuffix: "待定",
    fleetKpiWorkspaces: "活跃工作区",
    fleetKpiTerminalsSuffix: "等待终端",
    fleetKpiAttention: "待你处理",
    fleetKpiAttentionClear: "队列清空",
    fleetKpiProgress: "总验收进度",
    fleetKpiHealth: "边界与诚实度",
    fleetKpiHealthClean: "零偏离零告警",
    fleetKpiHealthDriftSuffix: "偏离",
    fleetKpiHealthWarningsSuffix: "告警",
    inspectorStatFiles: "匹配改动",
    inspectorStatVerify: "验证状态",
    inspectorStatLineage: "血缘连线",
    inspectorStatNotRun: "尚未验证",
    tryItCopyOutput: "复制输出",
    tryItCopiedOutput: "已复制",
    contextOpenBtn: "上下文",
    contextModalTitle: "项目上下文与防漂移中心",
    contextModalSubtitle:
      "固化项目红线规则、锁定老板拍板决策、审计跨节点步调偏差，并预览自动注入 AI 的四层上下文包。",
    contextTabAudit: "同步体检",
    contextTabRules: "规则与基线",
    contextTabPacket: "上下文包预览",
    contextStatusSynced: "步调一致",
    contextStatusAttention: "需关注",
    contextStatusDrifted: "存在漂移",
    contextRevLabel: "版本",
    contextPackSyncedBadge: "已同步落盘",
    contextPackUnsyncedBadge: "待同步",
    contextKpiScore: "同步健康分",
    contextKpiInvariants: "已启用红线",
    contextKpiDecisions: "已锁定决策",
    contextKpiTokens: "上下文估算",
    contextLayersTitle: "PlanLens 如何防止需求增多后出现幻觉与遗忘",
    contextLayer1Title: "第 1 层 · 置顶固定记忆",
    contextLayer1Desc: "全局目标、红线规则与已锁定决策永远保留，不会随对话变长被静默裁掉。",
    contextLayer2Title: "第 2 层 · 上游与并行动态",
    contextLayer2Desc: "完整注入直接上游契约，并提醒并行返工或未细化空壳节点防止撞车。",
    contextLayer3Title: "第 3 层 · 全局里程碑摘要",
    contextLayer3Desc: "预算紧张时优先压缩远端老节点为单行契约，保住核心不变量完整。",
    contextLayer4Title: "第 4 层 · 防幻觉护栏",
    contextLayer4Desc: "强制要求改动老基线必重跑验证、误挂空壳边必纠正、原地更新节点。",
    contextIssuesTitle: "一致性与防漂移体检项",
    contextIssuesClear: "所有老基线、红线规则与在途派单均保持步调一致。",
    contextActiveDispatchesTitle: "在途任务上下文同步",
    contextActiveOutdatedBadge: "持有旧版",
    contextActiveEmpty: "当前没有未收敛的任务节点。",
    contextJumpToNodeBtn: "查看节点",
    contextSeverityHigh: "高风险",
    contextSeverityMedium: "中风险",
    contextSeverityLow: "提醒",
    contextInvariantsTitle: "项目红线 / 不变量规则",
    contextInvariantsEmpty:
      "暂未配置红线规则。建议添加 2–5 条核心约束，让每次派单的 AI 都遵守同一套约定。",
    contextInvariantTitlePlaceholder: "规则标题（例如：仅限本地 127.0.0.1）",
    contextInvariantRulePlaceholder: "写清 AI 在后续所有需求中都必须遵守的具体规则...",
    contextInvariantAddBtn: "添加规则",
    contextInvariantDeleteBtn: "删除",
    contextInvariantScopePlaceholder: "可选路径作用域（逗号分隔，如 ui/src/**；留空为全局红线）",
    contextInvariantScopeGlobalBadge: "全局",
    contextInvariantScopeScopedPrefix: "作用域: ",
    contextDecisionSettledBadge: "已沉降",
    contextDecisionPromotedBadge: "已晋升红线",
    contextDecisionPromoteBtn: "晋升为全局红线",
    contextDecisionPromotedToast: "已加入待保存红线，请点击「保存」生效。",
    contextInvariantEnabled: "已启用",
    contextInvariantDisabled: "已停用",
    contextCatArchitecture: "架构",
    contextCatProduct: "产品",
    contextCatUi: "UI 规范",
    contextCatQuality: "质量",
    contextCatBoundary: "边界",
    contextSettingsTitle: "派发自动注入与漂移拦截策略",
    contextAutoInjectLabel: "每次派发新需求或节点任务时自动注入四层上下文包",
    contextTokenBudgetLabel: "上下文 Token 预算上限",
    contextDriftPolicyLabel: "存在高风险上下文漂移时",
    contextDriftPolicyWarn: "仅提示警告（允许继续派发）",
    contextDriftPolicyBlock: "拦截派发（需先解决或勾选强制派发）",
    contextSaveBtn: "保存规则与策略",
    contextSavingBtn: "保存中...",
    contextSavedToast: "上下文规则已保存并同步落盘",
    contextLockedDecisionsTitle: "已锁定的老板拍板决策（ADR）",
    contextLockedDecisionsEmpty: "review.json 中暂无已锁定的假设决策。",
    contextAcceptedContractsTitle: "已验收里程碑契约基线",
    contextAcceptedContractsEmpty: "暂无已验收的里程碑节点。",
    contextContractFreshBadge: "证据新鲜",
    contextContractStaleBadge: "已过期",
    contextTargetLabel: "预览目标视角",
    contextTargetGlobal: "全局 / 新需求派单",
    contextTruncatedBadge: "已触发预算压缩",
    contextSyncBtn: "同步 context-pack.md",
    contextSyncingBtn: "同步中...",
    contextSyncedToast: "已同步生成 .planlens/context-pack.md",
    contextCopyBtn: "复制上下文包",
    contextCopiedToast: "已复制上下文包",
    contextReadonlyNote: "演示或只读模式下禁止修改与同步上下文规则。",
    newReqContextBannerTitle: "自动注入上下文",
    newReqContextRulesSuffix: "条红线",
    newReqContextDecisionsSuffix: "项决策",
    newReqContextBaselinesSuffix: "个基线",
    newReqContextDriftWarn: "检测到高风险上下文漂移，建议先处理返工或过期基线再继续叠新需求。",
    newReqContextForceCheckbox: "我已了解漂移风险，仍强制派发此需求",
    contextStaleServerError:
      "当前运行的 PlanLens 服务仍是旧版本进程，尚未加载 /api/context 接口与代理白名单；请重启对应本地服务后刷新页面。",
  },
};

export function getHumanStateLabel(
  state: HumanNodeState,
  locale: Locale,
  hasImplementation?: boolean,
): string {
  const t = MESSAGES[locale];
  if (state === "needs_decision" && hasImplementation === true) {
    return t.humanReviewWithDecision;
  }
  switch (state) {
    case "needs_decision":
      return t.humanNeedsDecision;
    case "needs_rework":
      return t.humanNeedsRework;
    case "blocked_upstream":
      return t.humanBlockedUpstream;
    case "in_progress":
      return t.humanInProgress;
    case "ready_for_review":
      return t.humanReadyForReview;
    case "human_accepted":
      return t.humanAccepted;
    case "waiting":
      return t.humanWaiting;
  }
}

export function getActivityKindLabel(kind: ActivityKind, locale: Locale): string {
  const t = MESSAGES[locale];
  switch (kind) {
    case "file_changed":
      return t.activityKindFileChanged;
    case "blueprint_updated":
      return t.activityKindBlueprintUpdated;
    case "review_saved":
      return t.activityKindReviewSaved;
    case "review_submitted":
      return t.activityKindReviewSubmitted;
    case "verify_start":
      return t.activityKindVerifyStart;
    case "verify_done":
      return t.activityKindVerifyDone;
    case "terminal_connected":
      return t.activityKindTerminalConnected;
    case "terminal_disconnected":
      return t.activityKindTerminalDisconnected;
    case "agent_note":
      return t.activityKindAgentNote;
  }
}

export function getNodeStatusLabel(status: NodeStatus, locale: Locale): string {
  const t = MESSAGES[locale];
  switch (status) {
    case "verified":
      return t.statusVerified;
    case "implemented_unverified":
      return t.statusUnverified;
    case "in_progress":
      return t.statusInProgress;
    case "not_started":
      return t.statusNotStarted;
    case "drift_or_failed":
      return t.statusFailed;
  }
}

export function getRiskLabel(risk: RiskLevel, locale: Locale): string {
  const t = MESSAGES[locale];
  switch (risk) {
    case "high":
      return t.riskHigh;
    case "medium":
      return t.riskMedium;
    case "low":
      return t.riskLow;
  }
}

export function getFileStatusLabel(status: ChangedFileStatus, locale: Locale): string {
  const t = MESSAGES[locale];
  switch (status) {
    case "added":
      return t.fileStatusAdded;
    case "deleted":
      return t.fileStatusDeleted;
    case "untracked":
      return t.fileStatusUntracked;
    default:
      return t.fileStatusModified;
  }
}

export const DEMO_DEFAULT_GENERAL_NOTES_EN =
  "Keep gateway timeout conservative for mobile checkouts.";

export const DEMO_ZH_OVERLAY = {
  blueprintTitle: "结账支付失败重试",
  blueprintTitlesByEn: {
    "Checkout Payment Retry": "结账支付失败重试",
  } as Record<string, string>,
  nodes: {
    "retry-policy": {
      title: "重试策略与退避算法",
      summary: "识别可重试的支付网关错误（429、502、503 及超时），并计算带随机抖动的指数退避延迟。",
    },
    "idempotency-store": {
      title: "幂等键存储",
      summary: "以 24 小时 TTL 持久化结账尝试的幂等键，使重试扣款时返回原始回执，避免重复扣费。",
    },
    "gateway-client": {
      title: "支付网关适配器",
      summary: "为发往支付网关的扣款请求附加 Idempotency-Key 请求头与 AbortSignal 超时控制。",
    },
    "checkout-controller": {
      title: "结账重试控制器",
      summary: "在结账提交接口中编排重试循环；当挂起中的扣款耗尽重试次数时返回 202 Accepted。",
    },
    "retry-metrics": {
      title: "重试可观测性与告警",
      summary: "上报重试次数、恢复成功扣款及重试耗尽失败的结构化计数指标。",
    },
  } as Record<string, { title: string; summary: string }>,
  edges: {
    "attempt index": "尝试序号",
    "backoff schedule": "退避计划",
    "dedup key": "去重幂等键",
    "charge result": "扣款结果",
    "attempt events": "尝试事件",
  } as Record<string, string>,
  assumptions: {
    "a-backoff-curve": "采用指数退避策略：基础延迟 200ms、最多重试 3 次，并附加 ±20% 随机抖动。",
    "a-timeout-budget":
      "单次 HTTP 请求超时设为 4000ms，确保最坏情况下的结账总延迟控制在 15 秒以内。",
    "a-exhausted-http": "当所有重试均因瞬态错误失败时，返回 503 并附带 Retry-After 响应头。",
  } as Record<string, string>,
  options: {
    "200ms base / 3 attempts": "200ms 基础延迟 / 最多 3 次",
    "500ms base / 4 attempts": "500ms 基础延迟 / 最多 4 次",
    "4000ms per attempt (max ~13.4s)": "单次 4000ms（最坏约 13.4s）",
    "2500ms per attempt (max ~8.9s)": "单次 2500ms（最坏约 8.9s）",
    "8000ms per attempt (max ~25.4s)": "单次 8000ms（最坏约 25.4s）",
    "503 with Retry-After header": "返回 503 与 Retry-After 头",
    "202 queued for async webhook retry": "返回 202 并入队异步 webhook 重试",
  } as Record<string, string>,
  generalNotes: "移动端结账场景请保持网关超时配置保守。",
};

export function getDemoBlueprintTitle(title: string, isDemo: boolean, locale: Locale): string {
  if (!isDemo || locale !== "zh") return title;
  return DEMO_ZH_OVERLAY.blueprintTitlesByEn[title] ?? title;
}

export function getDemoNodeTitle(
  nodeId: string,
  title: string,
  isDemo: boolean,
  locale: Locale,
): string {
  if (!isDemo || locale !== "zh") return title;
  return DEMO_ZH_OVERLAY.nodes[nodeId]?.title ?? title;
}

export function getDemoNodeSummary(
  nodeId: string,
  summary: string,
  isDemo: boolean,
  locale: Locale,
): string {
  if (!isDemo || locale !== "zh") return summary;
  return DEMO_ZH_OVERLAY.nodes[nodeId]?.summary ?? summary;
}

export function getDemoEdgeLabel(
  label: string | undefined,
  isDemo: boolean,
  locale: Locale,
): string | undefined {
  if (!label || !isDemo || locale !== "zh") return label;
  return DEMO_ZH_OVERLAY.edges[label] ?? label;
}

export function getDemoAssumptionStatement(
  assumptionId: string,
  statement: string,
  isDemo: boolean,
  locale: Locale,
): string {
  if (!isDemo || locale !== "zh") return statement;
  return DEMO_ZH_OVERLAY.assumptions[assumptionId] ?? statement;
}

export function getDemoOptionLabel(option: string, isDemo: boolean, locale: Locale): string {
  if (!isDemo || locale !== "zh") return option;
  return DEMO_ZH_OVERLAY.options[option] ?? option;
}

export function getDemoGeneralNotes(notes: string, isDemo: boolean, locale: Locale): string {
  if (!isDemo || locale !== "zh") return notes;
  if (notes === DEMO_DEFAULT_GENERAL_NOTES_EN) {
    return DEMO_ZH_OVERLAY.generalNotes;
  }
  return notes;
}
