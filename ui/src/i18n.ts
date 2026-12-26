import type {
  ChangedFileStatus,
  ExampleVersionView,
  ExampleView,
  FleetAttentionItem,
  FleetServerStatus,
  HumanNodeState,
  ReconciledNode,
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
  retry: string;
  demoBadge: string;
  detachedHead: string;
  baseRefLiteralWarning: string;
  baseRefBadWarning: string;
  sseLive: string;
  sseConnecting: string;
  sseStreamTitlePrefix: string;
  unsavedChanges: string;
  dismissNotification: string;
  checkPassed: string;
  checkFailed: string;
  checkStillFails: string;
  verifyModalTitle: string;
  verifyModalDesc: string;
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
  verifyDisabledDemo: string;
  verifyDisabledReadonly: string;
  verifyDisabledNoCmd: string;
  inputBefore: string;
  outputAfter: string;
  section2Title: string;
  generalNotesLabel: string;
  generalNotesPlaceholder: string;
  matchedGitFilesTitle: string;
  noMatchedFiles: string;
  honestyScanTitle: string;
  zeroWarnings: string;
  warningSingularSuffix: string;
  warningPluralSuffix: string;
  latestEvidenceTitle: string;
  runningVerify: string;
  runVerifyCmd: string;
  terminalWaitingPrefix: string;
  terminalWaitingSuffix: string;
  terminalReady: string;
  confirmSendToTerminalCta: string;
  sendingToTerminal: string;
  toastConfirmedDemo: string;
  toastPromptCopied: string;
  liveStreamWaiting: string;
  scopeRebaseBtn: string;
  toastScopeAcceptedPrefix: string;
  toastScopeRebasedPrefix: string;
  humanNeedsDecision: string;
  humanNeedsRework: string;
  humanBlockedUpstream: string;
  humanInProgress: string;
  humanReadyForReview: string;
  humanAccepted: string;
  humanChecked: string;
  humanExisting: string;
  humanUnfinished: string;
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
  timelineKindReject: string;
  timelineKindCode: string;
  timelineKindVerifyPass: string;
  timelineKindVerifyFail: string;
  timelineKindRework: string;
  timelineKindAccepted: string;
  copyToAgentBtn: string;
  copySaveFirst: string;
  copyNotSaved: string;
  diffWrapLines: string;
  iterationDeliveredBadge: string;
  iterationExpandBtn: string;
  iterationNodesCountSuffix: string;
  iterationArchiveBtn: string;
  iterationArchivingBtn: string;
  iterationArchivedToastPrefix: string;
  iterationFoldAllBtn: string;
  reworkedHealedNotePrefix: string;
  reworkSourceBadge: string;
  verifyFilterWarningLabel: string;
  reworkDetailSignoffPrefix: string;
  reworkDetailSignoffEmpty: string;
  reworkDetailOverridePrefix: string;
  reworkDetailRejectPrefix: string;
  reworkDetailUpstreamPrefix: string;
  reworkDetailUpstreamSuffix: string;
  fleetActiveTitle: string;
  fleetCurrentBadge: string;
  fleetNeedsAttentionSuffix: string;
  fleetQuietSection: string;
  fleetNotifyToggle: string;
  fleetNotifyActive: string;
  fleetNotifyTitle: string;
  attentionAllClear: string;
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
  signoffTakeBackYes: string;
  signoffTakeBackNo: string;
  signoffTakeBackHint: string;
  ciFailLabel: string;
  viewTabMap: string;
  focusDriftNotice: string;
  focusDriftInspectBtn: string;
  techDetailsDrawerTitle: string;
  outcomesTitle: string;
  nextAttentionItemBtn: string;
  scopeDriftModalTitle: string;
  scopeDriftAllFilesLabel: string;
  scopeDriftExplainLoading: string;
  scopeDriftCausedByLabel: string;
  scopeDriftReasonLabel: string;
  scopeDriftReferencedByLabel: string;
  scopeDriftSuggestedNodeLabel: string;
  scopeDriftTargetNodeLabel: string;
  scopeDriftAcceptTargetBtn: string;
  scopeDriftShowRawDiffBtn: string;
  scopeDriftHideRawDiffBtn: string;
  saveFeedbackShortCta: string;
  mapTitle: string;
  viewTabFleet: string;
  fleetProjects: string;
  fleetBroken: string;
  fleetOpenItemBtn: string;
  fleetOpenWorkspaceBtn: string;
  fleetDetachBtn: string;
  fleetDetachConfirmBtn: string;
  fleetDetachTitle: string;
  fleetDetachingBtn: string;
  fleetDetachToastOk: string;
  fleetDetachSelfStoppedToast: string;
  fleetDetachToastErr: string;
  fleetWorkerWaitingBadge: string;
  fleetProgressSuffix: string;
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
  launchOrcaMissing: string;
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
  orcaTerminalsOpen: string;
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
  dispatchSectionTitle: string;
  dispatchOpenBtn: string;
  dispatchRetryBtn: string;
  dispatchSubmitBtn: string;
  dispatchSubmittingBtn: string;
  dispatchAnywayBtn: string;
  unsavedWarn: string;
  unsavedKeep: string;
  unsavedDiscard: string;
  reviewSaved: string;
  newRequestSaved: string;
  dispatchWaiting: string;
  dispatchSent: string;
  dispatchInbox: string;
  dispatchNobody: string;
  dispatchBlocked: string;
  dispatchFailed: string;
  dispatchNotSaved: string;
  dispatchSaveAndSendBtn: string;
  saveBusy: string;
  saveNotRecorded: string;
  saveFailedPrefix: string;
  saveConflict: string;
  conflictNotes: string;
  conflictEmpty: string;
  conflictNow: string;
  conflictNoVerdict: string;
  conflictKept: string;
  conflictReworded: string;
  conflictGone: string;
  homelessTitle: string;
  homelessCopyBtn: string;
  homelessDropBtn: string;
  nodeGone: string;
  lostHandledBtn: string;
  rulesErrConflict: string;
  rulesNotForTooLong: string;
  dispatchExtraPlaceholder: string;
  runnerModelLabel: string;
  runnerModelDefaultOption: string;
  runnerModelCustomOption: string;
  runnerModelCustomPlaceholder: string;
  runnerModelHint: string;
  runnerModelDefaultBadge: string;
  dispatchFeedbackBtn: string;
  dispatchOutputToggle: string;
  timelineKindDispatch: string;
  allDoneBannerTitle: string;
  allDoneBannerBtn: string;
  deliveryStageLabel: string;
  deliveryOpenBtn: string;
  deliveryModalTitle: string;
  deliveryModalSubtitle: string;
  deliveryChecklistTitle: string;
  deliveryCheckDone: string;
  deliveryCheckVerified: string;
  deliveryCheckBlockers: string;
  deliveryCheckBlockersClear: string;
  deliveryCheckUncommitted: string;
  deliveryReadyBadge: string;
  deliveryNotReadyBadge: string;
  deliveryVerifyAllBtn: string;
  deliveryCommitSectionTitle: string;
  deliveryCommitSafetyBadge: string;
  deliveryCommitMessageLabel: string;
  deliveryCommitSubmitBtn: string;
  deliveryCommitAnywayBtn: string;
  deliveryDoubtsTitle: string;
  deliveryNewFiles: string;
  deliveryKeptBase: string;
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
  cmdPaletteActionTheme: string;
  cmdPaletteActionLang: string;
  cmdPaletteActionNewReq: string;
  cmdPaletteActionDelivery: string;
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
  canvasPendingChipSuffix: string;
  contextTitle: string;
  contextSubtitle: string;
  contextTabFindings: string;
  contextTabPacket: string;
  journalNoteOnce: string;
  journalNoteStanding: string;
  noteOnceLabel: string;
  noteOnceHint: string;
  signoffAcceptNotePlaceholder: string;
  rulesRecentTitle: string;
  rulesConflictBadge: string;
  rulesVersionN: string;
  rulesMergeBtn: string;
  rulesNewBadge: string;
  rulesLeftPlanBadge: string;
  rulesLeftPlanNote: string;
  rulesRetiredBadge: string;
  rulesBefore: string;
  rulesAfter: string;
  rulesMergedLabel: string;
  rulesSeenBtn: string;
  rulesUndoBtn: string;
  rulesEditBtn: string;
  rulesForgottenTitle: string;
  rulesKeepBtn: string;
  rulesDismissBtn: string;
  rulesAddBtn: string;
  rulesEmpty: string;
  rulesUnsortedBadge: string;
  rulesFromRepository: string;
  rulesChangeBtn: string;
  rulesRetireBtn: string;
  rulesRetireConfirm: string;
  rulesGoneTitle: string;
  rulesMergedInto: string;
  rulesPathsLabel: string;
  rulesWholeProject: string;
  rulesNotForLabel: string;
  rulesForbidLabel: string;
  rulesTextLabel: string;
  rulesCharsLeft: string;
  rulesPathsInput: string;
  rulesNotForInput: string;
  rulesForbidInput: string;
  rulesSaveBtn: string;
  rulesUnsavedTitle: string;
  rulesNowReads: string;
  rulesDoneToast: string;
  rulesDeadEndsTitle: string;
  rulesDeadEndText: string;
  rulesDeadEndReason: string;
  rulesDeadEndFiles: string;
  rulesDeadEndAdd: string;
  rulesConfirmBtn: string;
  rulesOldTitle: string;
  rulesConvertBtn: string;
  rulesArchiveBtn: string;
  rulesErrEmpty: string;
  rulesErrTooLong: string;
  rulesErrBadPath: string;
  rulesErrBadForbid: string;
  rulesErrUnknown: string;
  rulesErrStale: string;
  rulesErrReplaced: string;
  rulesErrUnchanged: string;
  rulesErrNoPrevious: string;
  rulesErrUnreadable: string;
  rulesErrBusy: string;
  rulesErrSecret: string;
  contextNoFindings: string;
  contextJumpToNodeBtn: string;
  contextSerious: string;
  ruleViolationsNotice: string;
  ruleUncheckedLabel: string;
  contextSettingsTitle: string;
  contextAutoInjectLabel: string;
  contextTokenBudgetLabel: string;
  contextDriftPolicyLabel: string;
  contextDriftPolicyWarn: string;
  contextDriftPolicyBlock: string;
  contextSaveBtn: string;
  contextSavingBtn: string;
  contextSavedToast: string;
  contextTargetLabel: string;
  contextTargetNew: string;
  contextSize: string;
  contextSizeCut: string;
  contextReadonlyNote: string;
  newReqContextBannerTitle: string;
  newReqContextRulesSuffix: string;
  newReqContextDecisionsSuffix: string;
  newReqContextBaselinesSuffix: string;
  newReqContextDriftWarn: string;
  newReqContextForceCheckbox: string;
  contextStaleServerError: string;
  contextTabJournal: string;
  contextRulesUnreadable: string;
  journalResumeTitle: string;
  journalProgressLabel: string;
  journalNextStepLabel: string;
  journalPendingDecisionsLabel: string;
  journalRepeatedFailuresLabel: string;
  journalAttemptUnconfirmed: string;
  journalDeliveryTitle: string;
  journalDeliveryNotInstalled: string;
  journalDeliveryOutdated: string;
  journalDeliveryNever: string;
  journalDeliveryUnsupported: string;
  journalDeliveryLast: string;
  journalDeliveryRunHint: string;
  journalFilterAll: string;
  journalFilterDecisions: string;
  journalFilterExperience: string;
  journalFilterProgress: string;
  journalRefreshBtn: string;
  journalEmpty: string;
  journalOlderHidden: string;
  journalDecision: string;
  journalDecisionInvalidated: string;
  journalDecisionReworded: string;
  journalDecisionNodeRemoved: string;
  journalActionApprove: string;
  journalActionReject: string;
  journalActionOverride: string;
  journalAttemptFailed: string;
  journalAttemptPartial: string;
  journalAttemptWorked: string;
  journalLesson: string;
  journalMilestone: string;
  journalAccepted: string;
  journalRework: string;
  journalSourceAgent: string;
  journalResolvedBadge: string;
  journalWithdrawnBadge: string;
  journalWithdrawBtn: string;
  journalWithdrawConfirmBtn: string;
  journalWithdrawReasonPlaceholder: string;
  journalWithdrawReasonLabel: string;
  journalRestoreBtn: string;
  journalWithdrawnToast: string;
  journalRestoredToast: string;
  journalChangeDecisionBtn: string;
  newReqRelatedTitle: string;
  newReqRelatedHint: string;
  newReqRelatedUnavailable: string;
  newReqRelatedDelivered: string;
  newReqRelatedInProgress: string;
  newReqRelatedRework: string;
  newReqRelatedFailed: string;
  newReqRelatedLesson: string;
  newReqRelatedOutdated: string;
  newReqRelatedElsewhere: string;
  newReqRulesUnreadableWarn: string;
  checksFailed: string;
  checksCannotRun: string;
  checksLacks: string;
  checksChanged: string;
  checksChangedFailed: string;
  checksWillRerun: string;
  checksExamples: string;
  checksEarlier: string;
  checksSelf: string;
  checksNotRun: string;
  checksUnconfirmed: string;
  checksElsewhere: string;
  checksOtherBranch: string;
  checksNone: string;
  checksNotStarted: string;
  checksExamplesChip: string;
  ownerDecide: string;
  ownerLook: string;
  ownerLookAgain: string;
  lookTitle: string;
  ownerUnproven: string;
  ownerBrought: string;
  ownerBroughtBack: string;
  ownerUntouched: string;
  ownerFails: string;
  ownerUnchecked: string;
  ownerNoCheck: string;
  ownerHalfDone: string;
  ownerMarks: string;
  ownerAccepted: string;
  ownerChecked: string;
  ownerChangedSince: string;
  ownerChangedLately: string;
  ownerChangedAgo: string;
  ownerUpstreamBack: string;
  ownerSentBack: string;
  ownerChoiceChanged: string;
  ownerBlocked: string;
  ownerUnsaved: string;
  ownerAnswered: string;
  ownerTookBack: string;
  exTitle: string;
  exAddBtn: string;
  exConfirmAllBtn: string;
  exConfirmAllNote: string;
  exPassed: string;
  exUnstable: string;
  exNotRun: string;
  exElsewhere: string;
  exOtherWorktree: string;
  exWaitingBadge: string;
  exSelfTestBadge: string;
  exCaughtBadge: string;
  exStartsWith: string;
  exExpected: string;
  exNothing: string;
  exOnlyRuns: string;
  exOnlyAnswers: string;
  exHas: string;
  exHasNot: string;
  exErrorHas: string;
  exExitCode: string;
  exStatusCode: string;
  exActual: string;
  exAsExpected: string;
  exLastSeen: string;
  exBefore: string;
  exNow: string;
  exMore: string;
  exPrepare: string;
  exInput: string;
  exHeaders: string;
  exBody: string;
  exRulesLabel: string;
  exLastRun: string;
  exBlocked: string;
  exAdviceFix: string;
  exAdviceRule: string;
  exAdviceSentBack: string;
  exAdviceAsked: string;
  exAdviceUnconfirmed: string;
  exYouSaid: string;
  exOldWording: string;
  exNewWording: string;
  exUseNewBtn: string;
  exKeepOldBtn: string;
  exConfirmBtn: string;
  exConfirmNote: string;
  exOnGuardNote: string;
  exManualOnly: string;
  exWhyService: string;
  exWhyManual: string;
  exWhyTouches: string;
  exWhyWrites: string;
  exWhyNotRepeatable: string;
  exWhyNeverAsked: string;
  exWhyNoGit: string;
  exErrors: string;
  exOldBuild: string;
  exEditBtn: string;
  exDropBtn: string;
  exDropConfirm: string;
  exRunBtn: string;
  exRunning: string;
  exNewTitle: string;
  exKindCommand: string;
  exKindHttp: string;
  exFieldTitle: string;
  exFieldRun: string;
  exFieldRequest: string;
  exFieldServe: string;
  exFieldEquals: string;
  exFieldSilent: string;
  exFieldContains: string;
  exMoreOptions: string;
  exFieldPrepare: string;
  exFieldHeaders: string;
  exFieldExcludes: string;
  exFieldJson: string;
  exFieldStderr: string;
  exFieldExitCode: string;
  exFieldStatus: string;
  exFieldPort: string;
  exFieldTimeout: string;
  exSaveNote: string;
  exErrShape: string;
  exErrRequestPath: string;
  exErrSaysNothing: string;
  exErrSecret: string;
  exErrStale: string;
  exErrUnchanged: string;
  exErrJson: string;
  exNoneYet: string;
  exAskAiBtn: string;
  exAskAiText: string;
  exTouchingTitle: string;
  exAcceptWith: string;
  exAcceptNote: string;
  exAcceptChanged: string;
  exAcceptRefused: string;
  exGone: string;
  oldRecordsTitle: string;
  oldTryIt: string;
  rulesExamples: string;
  rulesNoExamples: string;
  deliveryRunExamplesBtn: string;
  exNoOutput: string;
  homeJustNow: string;
  homeFailsNow: string;
  homeDoubtful: string;
  homeNewWording: string;
  homeLostRework: string;
  homeLostReject: string;
  homeTask: string;
  homeTaskFeedback: string;
  homeDiffers: string;
  homeOwnCheck: string;
  homeMoreWrong: string;
  homeTogether: string;
  homeOthers: string;
  homeExampleFails: string;
  homeMaybeOld: string;
  homeNotByItself: string;
  homeFromTo: string;
  homeQuestions: string;
  homeYouAsked: string;
  homeDone: string;
  homeSelfOnly: string;
  homeUnchecked: string;
  homeRules: string;
  homeDeadEnds: string;
  homeExamples: string;
  rulesOneAtATime: string;
  rulesMaybeBroken: string;
  homeAndMore: string;
  homeShowRest: string;
  homeUnconfirmed: string;
  homeFilesLabel: string;
  hookCopied: string;
  hookCursorNote: string;
  /** Two lines to copy; `{command}` runs PlanLens on this computer. */
  hookCursorLines: string;
  homeNow: string;
  homeLater: string;
  homeModules: string;
  homeOpenGroup: string;
  homeWaitingGroup: string;
  homeUnfinishedGroup: string;
  homeOtherGroup: string;
  homeWholeProject: string;
  homeCodeUnreadable: string;
  homeFilesUnreadable: string;
  homeRulesTitle: string;
  homeRulesFailed: string;
  homeContextBtn: string;
  homeClosePanel: string;
  homeDetailsBtn: string;
  homeCompareBtn: string;
  homeDecideBtn: string;
  homeLookAgainBtn: string;
  homeSendBackBtn: string;
  homeRecommended: string;
  homeSeenAllBtn: string;
  homeNoticedTitle: string;
  homeGuardsTitle: string;
  homeGuardsNote: string;
  homeChecked: string;
  homeCheckedBefore: string;
  homeStandingAgo: string;
  homeEmpty: string;
  homeHooks: string;
  homeFirstRule: string;
  homeManyFailing: string;
  homeManyBroken: string;
  homeManyWordings: string;
  homeManyTasks: string;
  homeManyDecisions: string;
  homeManyConflicts: string;
  homeManyLost: string;
  homeManyReviews: string;
  rerunBtn: string;
  rerunAsk: string;
  rerunLeftOut: string;
  rerunStart: string;
  rerunRunning: string;
  rerunPassed: string;
  rerunFailed: string;
  areaMenuLabel: string;
  areaRename: string;
  areaMerge: string;
  areaMergeWith: string;
  areaReset: string;
  areaNameLabel: string;
  areaChanged: string;
  baseTitle: string;
  baseNote: string;
  baseFacts: string;
  baseLoadFailed: string;
  baseChanged: string;
  baseSeenBtn: string;
  baseCommands: string;
  baseChangesFiles: string;
  baseIsCheck: string;
  baseMakeCheck: string;
  baseCheckTitle: string;
  baseCheckSet: string;
  basePackages: string;
  baseHotFiles: string;
  baseTimes: string;
  baseRuleFiles: string;
  baseNewFolders: string;
  baseUncovered: string;
  basePlan: string;
  basePlanNote: string;
  planOfferBtn: string;
  planOfferNote: string;
  planAgainBtn: string;
  planOfferBusy: string;
  planLooking: string;
  workTitle: string;
  workWaitingTitle: string;
  workNote: string;
  workRunning: string;
  workWaiting: string;
  workBelongs: string;
  workAlso: string;
  workNowhere: string;
  workAlsoChip: string;
  workMore: string;
  workHomeless: string;
  crewAsked: string;
  crewDone: string;
  crewFailed: string;
  crewStopped: string;
  crewWaiting: string;
  gapFiles: string;
  gapGone: string;
  gapChanged: string;
  gapWentOn: string;
  gapBtn: string;
  viewTabHome: string;
  cmdPaletteActionHome: string;
  homeSavedWaiting: string;
  homeAllSelfOnly: string;
  homeWhich: string;
  homeRanPassed: string;
  homeRanFailed: string;
  homeRulesHere: string;
  planFile: string;
  errFileLine: string;
  errFileContent: string;
  errBadFolderName: string;
  errFolderExists: string;
  errFolderMissing: string;
  errServiceNotStarted: string;
  errNoAnswer: string;
  errProjectNotRunning: string;
  errOrcaFailed: string;
  errNothingToSeal: string;
  errPlanInWork: string;
  errCommitFailed: string;
  errNothingToCommit: string;
  errRunnerUnavailable: string;
  errBadModel: string;
  errCheckTooSlow: string;
  errStateFailed: string;
  offline: string;
  ownService: string;
  errOtherProject: string;
  staleShown: string;
  staleStart: string;
  staleRepair: string;
  staleWait: string;
  staleOther: string;
  staleOpenOther: string;
  checkNotRun: string;
  loadBack: string;
  fleetNoAnswer: string;
  fleetUnreadable: string;
  fleetNoAnswerWhy: string;
  fleetUnknown: string;
  fleetQueueUnknown: string;
  runnerFromRepo: string;
  runnerRuns: string;
  runnerLeftOut: string;
  checkingNow: string;
  nothingToSave: string;
}

export const MESSAGES: Record<Locale, Messages> = {
  en: {
    pageTitle: "PlanLens",
    languageSwitcherLabel: "Language",
    loadingWorkbench: "Reading the project...",
    unableToLoadTitle: "The project could not be read",
    retry: "Retry",
    demoBadge: "Demo",
    detachedHead: "no branch",
    baseRefLiteralWarning:
      "The plan does not say from which commit changes count, so committed ones do not show. Run planlens init once more to settle that.",
    baseRefBadWarning:
      "Changes cannot be compared with the starting point {ref}, so some may be missing.",
    sseLive: "updates by itself",
    sseConnecting: "connecting",
    sseStreamTitlePrefix: "This page",
    unsavedChanges: "Something is not saved yet",
    dismissNotification: "Dismiss notification",
    checkPassed: "“{title}” was checked: it passes",
    checkFailed: "“{title}” was checked: it fails",
    checkStillFails: "“{title}” was checked again: it still fails",
    verifyModalTitle: "Look at the command before it runs",
    verifyModalDesc:
      "It is the check of “{title}” and runs in the project folder. You are asked about each command only once.",
    verifyModalCloseLabel: "Close",
    verifyModalExactCmd: "Command",
    cancel: "Cancel",
    runCommand: "Run it",
    driftModalCloseLabel: "Close",
    loadingDiff: "Reading the changes...",
    couldNotLoadDiffPrefix: "The changes could not be read:",
    copyModalTitle: "Copy for the AI",
    copyModalDescPrefix: "The browser does not allow copying by itself. Press ",
    copyModalDescSuffix: " to copy the text below.",
    copyModalCloseLabel: "Close",
    done: "Done",
    exitCodePrefix: "exit",
    noOutputCaptured: "(no output)",
    noDiffLines: "This file has no changes to show.",
    riskHigh: "high risk",
    riskMedium: "medium risk",
    riskLow: "low risk",
    fileStatusAdded: "added",
    fileStatusDeleted: "deleted",
    fileStatusUntracked: "new file",
    fileStatusModified: "modified",
    assumptionStaleTooltip: "The question was reworded after you answered",
    assumptionStaleBadge: "reworded",
    assumptionUnsavedBadge: "not saved yet",
    decisionApproved: "Approved",
    decisionOverridden: "Changed",
    decisionRejected: "Rejected",
    recommendedPrefix: "Recommended:",
    actionApprove: "Approve",
    actionOverride: "Choose another",
    actionReject: "Reject",
    selectReplacementOption: "Which one instead:",
    specifyOverrideChoice: "What instead:",
    recommendedTag: "recommended",
    enterPreferredBehavior: "Write what you want...",
    noteLabelPrefix: "Note for",
    notePlaceholderActive: "Anything to add? (optional)",
    notePlaceholderInactive: "Choose one first, then add a note",
    verifyDisabledDemo: "This is a demo, nothing is run",
    verifyDisabledReadonly: "This page is read-only, nothing is run",
    verifyDisabledNoCmd: "It has no check of its own",
    inputBefore: "Before",
    outputAfter: "After",
    section2Title: "Questions for you",
    generalNotesLabel: "Overall note (goes to the AI with your feedback)",
    generalNotesPlaceholder: "Anything about the project as a whole...",
    matchedGitFilesTitle: "Files changed",
    noMatchedFiles: "None of its files have changed.",
    honestyScanTitle: "Marks left in the code",
    zeroWarnings: "none",
    warningSingularSuffix: "mark",
    warningPluralSuffix: "marks", // planlens-ignore
    latestEvidenceTitle: "Last check",
    runningVerify: "Running...",
    runVerifyCmd: "Run its check",
    terminalWaitingPrefix: "A terminal waits for you (",
    terminalWaitingSuffix: ")",
    terminalReady: "No terminal waits for you",
    confirmSendToTerminalCta: "Save and send to the terminal",
    sendingToTerminal: "Saving...",
    toastConfirmedDemo: "Demo: nothing was saved, only the waiting terminal was told",
    toastPromptCopied: "Copied. Paste it to the AI.",
    liveStreamWaiting: "Running, no output yet...",
    scopeRebaseBtn: "Count from the present code on",
    toastScopeAcceptedPrefix: "Added to the plan: ",
    toastScopeRebasedPrefix: "Changes count from the present code on, starting point ",
    humanNeedsDecision: "Waiting for your decision",
    humanNeedsRework: "Sent back, waiting for the AI",
    humanBlockedUpstream: "Held up by earlier work",
    humanInProgress: "In progress",
    humanReadyForReview: "Waiting for you to look",
    humanAccepted: "Accepted",
    humanChecked: "Done",
    humanExisting: "Already there",
    humanUnfinished: "Half finished",
    humanWaiting: "Not started",
    lifecycleStagePlan: "To decide",
    lifecycleStageBuild: "In progress",
    lifecycleStageVerify: "To look at",
    lifecycleStageDone: "Done",
    lifecycleStageWaiting: "Not started",
    lifecycleLayerLabel: "Step",
    lifecycleBarTooltip: "You decide, the AI builds, you look",
    blueprintGoalPrefix: "Goal:",
    dagUpstreamBadge: "↑ Before it",
    dagDownstreamBadge: "↓ After it",
    lineageCardTitle: "Where it comes from, and what happened",
    lineageOriginLabel: "Comes from",
    lineageOriginKindGoal: "the goal",
    lineageOriginKindDecision: "a decision",
    lineageOriginKindRequirement: "a request",
    lineageOriginKindDependency: "needed by another",
    lineageOriginFallbackGoal: "Part of the project's goal",
    lineageUpstreamLabel: "Needs first",
    lineageUpstreamNone: "nothing",
    lineageDownstreamLabel: "Comes after it",
    lineageDownstreamNone: "nothing",
    lineageTimelineLabel: "What happened",
    timelineKindOrigin: "Planned",
    timelineKindDecision: "Decided",
    timelineKindReject: "Rejected",
    timelineKindCode: "Code changed",
    timelineKindVerifyPass: "Check passed",
    timelineKindVerifyFail: "Check failed",
    timelineKindRework: "Sent back",
    timelineKindAccepted: "Accepted",
    copyToAgentBtn: "Copy for the AI",
    copySaveFirst: "Save and copy for the AI",
    copyNotSaved: "Your feedback was not saved, so nothing was copied.",
    diffWrapLines: "Wrap",
    iterationDeliveredBadge: "Delivered",
    iterationExpandBtn: "Expand",
    iterationNodesCountSuffix: " milestone(s)",
    iterationArchiveBtn: "Archive what is done",
    iterationArchivingBtn: "Archiving...",
    iterationArchivedToastPrefix: "Archived: ",
    iterationFoldAllBtn: "Fold what is delivered",
    reworkedHealedNotePrefix: "Please check this again. You asked for:",
    reworkSourceBadge: "Sent back",
    verifyFilterWarningLabel: "This check picks only some of the tests and may miss others",
    reworkDetailSignoffPrefix: "You sent it back",
    reworkDetailSignoffEmpty: "You sent it back without a note",
    reworkDetailOverridePrefix: "You chose another answer for",
    reworkDetailRejectPrefix: "You rejected",
    reworkDetailUpstreamPrefix: "Because",
    reworkDetailUpstreamSuffix: "was sent back",
    fleetActiveTitle: "All projects",
    fleetCurrentBadge: "Current",
    fleetNeedsAttentionSuffix: "waiting for you",
    fleetQuietSection: "Nothing waits here",
    fleetNotifyToggle: "Notify me",
    fleetNotifyActive: "Will notify you",
    fleetNotifyTitle:
      "Shows a system notification when something new waits for you while this page is out of sight",
    attentionAllClear: "Nothing waits for you",
    impactedBadge: "Affected",
    consequencePreviewTitle: "What each choice leads to",
    consequenceBefore: "Now",
    consequenceAfter: "If you pick this",
    consequencePros: "For it",
    consequenceCons: "Against it",
    consequenceAffectedNodes: "Affects:",
    consequenceExtraFiles: "Also changes:",
    consequenceUseOption: "Choose this",
    signoffAcceptedBtn: "Looks good",
    signoffReworkBtn: "Send back",
    signoffReworkPlaceholder: "What should change?",
    signoffDownstreamWarning: "These are affected as well:",
    signoffReworkReasonsTitle: "Why it has to be redone",
    signoffClearBtn: "Undo",
    signoffTakeBackYes: "Withdraw the approval",
    signoffTakeBackNo: "Withdraw the send-back",
    signoffTakeBackHint:
      "Once saved, it is as if you had not said it, and the AI no longer gets your note.",
    ciFailLabel: "fails",
    viewTabMap: "Map",
    focusDriftNotice: "changed outside the plan",
    focusDriftInspectBtn: "Inspect",
    techDetailsDrawerTitle: "Technical details (files, changes, check, note)",
    outcomesTitle: "What changes for whoever uses it",
    nextAttentionItemBtn: "Next →",
    scopeDriftModalTitle: "Changed outside the plan",
    scopeDriftAllFilesLabel: "Files",
    scopeDriftExplainLoading: "Finding out why it changed...",
    scopeDriftCausedByLabel: "Where it comes from",
    scopeDriftReasonLabel: "Why it changed",
    scopeDriftReferencedByLabel: "Used by",
    scopeDriftSuggestedNodeLabel: "Why this one is suggested",
    scopeDriftTargetNodeLabel: "Which milestone",
    scopeDriftAcceptTargetBtn: "Add it there",
    scopeDriftShowRawDiffBtn: "Show the changes",
    scopeDriftHideRawDiffBtn: "Hide the changes",
    saveFeedbackShortCta: "Save feedback",
    mapTitle: "Map",
    viewTabFleet: "All projects",
    fleetProjects: "Projects",
    fleetBroken: "Broken",
    fleetOpenItemBtn: "Go there",
    fleetOpenWorkspaceBtn: "Open",
    fleetDetachBtn: "Remove",
    fleetDetachConfirmBtn: "Yes, remove",
    fleetDetachTitle:
      "Takes it out of PlanLens: its service on this computer stops, the project files stay as they are",
    fleetDetachingBtn: "Removing...",
    fleetDetachToastOk: "Removed, the project files are untouched: ",
    fleetDetachSelfStoppedToast:
      "PlanLens for this project is stopped, the project files are untouched.",
    fleetDetachToastErr: "It could not be removed: ",
    fleetWorkerWaitingBadge: "A terminal waits for you",
    fleetProgressSuffix: "done",
    newRequestBtn: "New request",
    newRequestModalTitle: "New request",
    newRequestModalSubtitle: "Write down what you want to see, then choose an AI to do it.",
    newRequestWorkspaceLabel: "Which project",
    newRequestTitleLabel: "What you want, in one line",
    newRequestTitlePlaceholder: "e.g. let me name a short link myself",
    newRequestOutcomeLabel: "What it should be like when it is done",
    newRequestOutcomePlaceholder:
      "e.g. a short link with my own name opens the page it stands for. When the name is taken, I am asked for another one.",
    newRequestDependsLabel: "Which milestones it builds on (optional)",
    newRequestDependsAutoHint: "Found by itself if you choose none",
    newRequestRelationLabel: "How it relates to what is there",
    newRequestRelationAuto: "Work it out",
    newRequestRelationExtends: "Enhances",
    newRequestRelationDepends: "Depends on",
    newRequestRelationFixes: "Fixes",
    newRequestRelationParallel: "Parallel",
    newRequestRelationNotePlaceholder: "A short note (optional)",
    newRequestEdgePreviewPrefix: "On the map: ",
    newRequestEdgePreviewParallel: "stands alone",
    sharedFilesUpdatedNoticePrefix:
      "Other milestones have changed files they share with this one since:",
    sharedFilesRegressionVerifyBtn: "Run its check",
    newRequestRunnerLabel: "Which AI does it",
    newRequestRunnerHint: "To add another, write it into ~/.planlens/runners.json",
    newRequestRunnerAvailable: "Ready",
    newRequestRunnerUnavailable: "Not available",
    newRequestRunnerTerminalLive: "Waiting",
    newRequestSubmitBtn: "Submit",
    newRequestSubmittingBtn: "Submitting...",
    requestsStripTitle: "Requests",
    requestStatusQueued: "Not started",
    requestStatusDispatched: "Sent",
    requestStatusRunning: "Working on it",
    requestStatusDone: "AI has stopped",
    requestStatusFailed: "Failed",
    launchProjectBtn: "Add a project",
    launchModalTitle: "Add a project",
    launchModalSubtitle: "Add a folder on this computer, or create a new one.",
    launchTabOrcaAttach: "Existing project",
    launchTabOrcaNew: "New Orca worktree",
    launchTabLocalNew: "New empty project",
    launchOrcaUnavailable:
      "Orca is not running, and you can do without it: choose a folder above, or create a new empty project.",
    launchOrcaMissing:
      "Orca is not running, so this cannot be used now. “Existing project” and “New empty project” work without it.",
    launchLocalAttachTitle: "Choose a folder",
    launchLocalAttachDesc: "With or without git, with or without Orca.",
    launchLocalAttachPlaceholder: "/path/to/your-project or ~/projects/my-app",
    launchLocalBrowseBtn: "Browse...",
    launchLocalBrowsingBtn: "Choosing...",
    launchLocalBrowseUnsupported:
      "The folder picker cannot be opened here. Paste the full path of the folder instead.",
    launchOrcaSectionTitle: "Worktrees in Orca",
    launchOrcaNoWorktrees: "None found.",
    launchOrcaSearchPlaceholder: "Find by name, branch or path...",
    launchOrcaAttachedBadge: "Added",
    launchOrcaOpenExistingBtn: "Open",
    launchOrcaAttachBtn: "Add",
    launchOrcaAttachingBtn: "Adding...",
    launchRepoLabel: "Repository",
    launchWorktreeNameLabel: "Name",
    launchWorktreeNamePlaceholder: "e.g., feat-billing-api",
    launchProjectTitleLabel: "Name shown here",
    launchProjectGoalLabel: "Goal (optional)",
    launchProjectGoalPlaceholder: "What should come out in the end?",
    launchInitialAgentLabel: "Start an AI as well (optional)",
    launchInitialAgentNone: "Not now",
    launchInitialPromptLabel: "What to tell it first (optional)",
    launchInitialPromptPlaceholder: "e.g. read the README, then tell me your plan",
    launchParentDirLabel: "Where to put it",
    launchFolderNameLabel: "Folder name",
    launchCreateSubmitBtn: "Create",
    launchCreatingBtn: "Creating...",
    launchToastReady: "Project added: ",
    orcaTerminalsOpen: "Terminals open: {n}",
    orcaFocusBtn: "Show in Orca",
    terminalCloseBtn: "Close terminal",
    terminalClosingBtn: "Closing...",
    terminalClosedBadge: "Terminal closed",
    terminalReapedToastPrefix: "Closed ",
    terminalReapedToastSuffix: " Orca terminal(s) of accepted work",
    terminalManualClosedToast: "Its Orca terminal is closed.",
    terminalCloseFailedToast: "The terminal could not be closed: ",
    orcaFocusedToast: "Shown in Orca: ",
    newRequestRunnerOrcaBadge: "Opens in Orca",
    dispatchSectionTitle: "Who does it",
    dispatchOpenBtn: "Send to an AI",
    dispatchRetryBtn: "Send again",
    dispatchSubmitBtn: "Send",
    dispatchSubmittingBtn: "Sending...",
    dispatchAnywayBtn: "Send anyway",
    unsavedWarn: "What you wrote is not saved yet.",
    unsavedKeep: "Keep editing",
    unsavedDiscard: "Discard it",
    reviewSaved: "Your feedback is saved. ",
    newRequestSaved: ": requirement saved. ",
    dispatchWaiting: "Delivered to the terminal that was waiting.",
    dispatchSent: "Started {name} on it.",
    dispatchInbox: "Only saved to the inbox; no AI has started on it yet.",
    dispatchNobody: "No AI has started on it yet.",
    dispatchBlocked: "Not sent to any AI: these rule files cannot be read ({reason}).",
    dispatchFailed: "{name} did not start: {reason}",
    dispatchNotSaved: "Your feedback was not saved, so nothing was sent.",
    dispatchSaveAndSendBtn: "Save feedback and send",
    saveBusy:
      "Not saved: something else is being written right now. What you wrote is still here; try again in a moment.",
    saveNotRecorded:
      "Not saved: your verdict could not be recorded. What you wrote is still here; try again.",
    saveFailedPrefix: "Not saved, what you wrote is still here: ",
    saveConflict:
      "Not saved: these changed after you started writing. Yours are still here; press save again to use yours.",
    conflictNotes: "Overall note now reads: ",
    conflictEmpty: "(empty)",
    conflictNow: " is now: ",
    conflictNoVerdict: "no verdict",
    conflictKept: "keep the AI's choice",
    conflictReworded: ": the question was reworded. Check that your answer still fits.",
    conflictGone: " is no longer in the plan, so this was not saved. What you wrote is kept below.",
    homelessTitle: "Not saved, because what you wrote about is no longer in the plan",
    homelessCopyBtn: "Copy",
    homelessDropBtn: "Discard",
    nodeGone: "“{title}” is no longer in the plan.",
    lostHandledBtn: "Handled",
    rulesErrConflict: "This rule has two versions. Pick one.",
    rulesNotForTooLong: "Too long: an exception can have at most 1,000 characters.",
    dispatchExtraPlaceholder: "Anything else it should know? (optional)",
    runnerModelLabel: "Which model",
    runnerModelDefaultOption: "Its own default",
    runnerModelCustomOption: "Another model...",
    runnerModelCustomPlaceholder: "Name of the model, e.g. claude-sonnet-5-6",
    runnerModelHint: "Remembered for each AI",
    runnerModelDefaultBadge: "default",
    dispatchFeedbackBtn: "Send it to an AI",
    dispatchOutputToggle: "Its output",
    timelineKindDispatch: "Sent to an AI",
    allDoneBannerTitle: "All milestones are done",
    allDoneBannerBtn: "Deliver →",
    deliveryStageLabel: "Deliver",
    deliveryOpenBtn: "Deliver",
    deliveryModalTitle: "Deliver",
    deliveryModalSubtitle: "See what is missing, commit the changes, then start the next round.",
    deliveryChecklistTitle: "What is missing",
    deliveryCheckDone: "Done",
    deliveryCheckVerified: "Checks that pass",
    deliveryCheckBlockers: "Still open",
    deliveryCheckBlockersClear: "none",
    deliveryCheckUncommitted: "Files not committed",
    deliveryReadyBadge: "Ready",
    deliveryNotReadyBadge: "Not ready yet",
    deliveryVerifyAllBtn: "Run the checks of the milestones",
    deliveryCommitSectionTitle: "Commit the changes",
    deliveryCommitSafetyBadge: "Stays on this computer, nothing is pushed or merged",
    deliveryCommitMessageLabel: "Commit message",
    deliveryCommitSubmitBtn: "Commit",
    deliveryCommitAnywayBtn: "Commit anyway",
    deliveryDoubtsTitle: "Nothing is committed yet. Look at this first:",
    deliveryNewFiles:
      "Nothing is committed yet. More files have changed since you opened this: {names}. Look at the list, then commit once more.",
    deliveryKeptBase: "The starting point stays where it is. {why}",
    deliveryCommitSubmittingBtn: "Committing...",
    deliveryCommitCleanNote: "Everything is committed.",
    deliveryCommitToastOk: "Committed:",
    deliveryCopySummaryBtn: "Copy the delivery note",
    deliveryCopySummaryToastOk: "Delivery note copied",
    deliveryNextRoundBtn: "Start the next round",
    deliveryNextRoundToastOk: "A new round has begun, changes count from the present code on",
    deliveryMoreFilesSuffix: "more",
    themeSwitchToLight: "Switch to light",
    themeSwitchToDark: "Switch to dark",
    themeNameDark: "Dark",
    themeNameLight: "Light",
    cmdPaletteOpenLabel: "Find a milestone, a project or an action",
    cmdPalettePlaceholder: "Find a milestone, a project or an action...",
    cmdPaletteEmpty: "Nothing found.",
    cmdPaletteGroupActions: "Actions",
    cmdPaletteGroupNodes: "Milestones",
    cmdPaletteGroupWorkspaces: "Projects",
    cmdPaletteActionFleet: "Go to All projects",
    cmdPaletteActionMap: "Go to the Map",
    cmdPaletteActionTheme: "Switch between dark and light",
    cmdPaletteActionLang: "Switch language (EN / 中文)",
    cmdPaletteActionNewReq: "New request",
    cmdPaletteActionDelivery: "Deliver",
    cmdPaletteActionNextAttention: "Go to the next thing that waits",
    cmdPaletteHintNavigate: "Choose",
    cmdPaletteHintSelect: "Open",
    cmdPaletteHintClose: "Close",
    canvasZoomIn: "Zoom in",
    canvasZoomOut: "Zoom out",
    canvasFitView: "Show all of it",
    canvasResetZoom: "Actual size",
    canvasLegendUpstream: "Before it",
    canvasLegendDownstream: "After it",
    canvasLegendImpact: "Affected",
    canvasFilesChipSuffix: "changed",
    canvasPendingChipSuffix: "to decide",
    contextTitle: "Context",
    contextSubtitle: "What the AI knows when it starts, and what has happened in the project.",
    contextTabFindings: "Worth a look",
    contextTabPacket: "What the AI is told",
    journalNoteOnce: "only this time",
    journalNoteStanding: "holds from now on",
    noteOnceLabel: "Only this time",
    noteOnceHint: "If unchecked, the AI gets this every time until you withdraw it.",
    signoffAcceptNotePlaceholder: "Anything to add? (optional)",
    rulesRecentTitle: "Rules the AI changed",
    rulesConflictBadge: "Two versions disagree",
    rulesVersionN: "Version {n}",
    rulesMergeBtn: "Merge into one",
    rulesNewBadge: "New",
    rulesLeftPlanBadge: "Question left the plan",
    rulesLeftPlanNote:
      "The plan no longer has this question, or words it differently. Your choice still holds; drop it if you no longer need it.",
    rulesRetiredBadge: "Dropped",
    rulesBefore: "Before",
    rulesAfter: "After",
    rulesMergedLabel: "Folded in: ",
    rulesSeenBtn: "Got it",
    rulesUndoBtn: "Take back",
    rulesEditBtn: "Edit",
    rulesForgottenTitle: "Maybe not written down",
    rulesKeepBtn: "Make it a rule",
    rulesDismissBtn: "No need",
    rulesAddBtn: "Add a rule",
    rulesEmpty: "No rules yet.",
    rulesUnsortedBadge: "Your words, not tidied yet",
    rulesFromRepository: "Came with the repository, not from you",
    rulesChangeBtn: "Change",
    rulesRetireBtn: "Drop",
    rulesRetireConfirm: "Click again to drop",
    rulesGoneTitle: "No longer in use",
    rulesMergedInto: "folded into another rule",
    rulesPathsLabel: "Files: ",
    rulesWholeProject: "the whole project",
    rulesNotForLabel: "Does not apply to: ",
    rulesForbidLabel: "Banned words: ",
    rulesTextLabel: "The rule",
    rulesCharsLeft: "{n} characters left",
    rulesPathsInput: "Which files (comma separated; empty = whole project)",
    rulesNotForInput: "Does not apply to (optional)",
    rulesForbidInput: "Banned words (one per line, optional)",
    rulesSaveBtn: "Save",
    rulesUnsavedTitle: "What you were writing",
    rulesNowReads: "It now reads: ",
    rulesDoneToast: "Done",
    rulesDeadEndsTitle: "Dead ends",
    rulesDeadEndText: "What was tried",
    rulesDeadEndReason: "Why it failed",
    rulesDeadEndFiles: "Which files (optional)",
    rulesDeadEndAdd: "Add",
    rulesConfirmBtn: "Yes, it failed",
    rulesOldTitle: "Old notes, not sorted",
    rulesConvertBtn: "Make it a rule",
    rulesArchiveBtn: "Archive",
    rulesErrEmpty: "Write something first.",
    rulesErrTooLong: "Too long. Please shorten it.",
    rulesErrBadPath: "One of the file paths is not valid. Use paths inside the project.",
    rulesErrBadForbid: "One of the banned words is not written correctly.",
    rulesErrUnknown: "This item is gone. Showing the latest.",
    rulesErrStale: "Someone just changed this. Check the latest, then save.",
    rulesErrReplaced: "This rule was folded into another one. Change that one.",
    rulesErrUnchanged: "Nothing changed, or the same rule already exists.",
    rulesErrNoPrevious: "There is nothing earlier to go back to.",
    rulesErrUnreadable: "The records cannot be read, so nothing was saved.",
    rulesErrBusy: "Another change is being saved. Try again shortly.",
    rulesErrSecret:
      "A banned word is one of this project's passwords or keys, so it was not saved.",
    contextNoFindings: "Nothing to look after.",
    contextJumpToNodeBtn: "Open the milestone",
    contextSerious: "Serious",
    ruleViolationsNotice: "The added code may break a rule",
    ruleUncheckedLabel: "the pattern is too slow, not checked to the end",
    contextSettingsTitle: "Settings",
    contextAutoInjectLabel:
      "Send the rules, the progress and related milestones along with every task",
    contextTokenBudgetLabel: "How many tokens at most",
    contextDriftPolicyLabel: "A new request while something serious is open",
    contextDriftPolicyWarn: "Warns me, but can go out",
    contextDriftPolicyBlock: "Waits until I confirm",
    contextSaveBtn: "Save settings",
    contextSavingBtn: "Saving...",
    contextSavedToast: "Settings saved",
    contextTargetLabel: "With the task",
    contextTargetNew: "A new request",
    contextSize: "About {n} tokens, {max} at most",
    contextSizeCut: "About {n} tokens, {max} at most, so some of it was shortened",
    contextReadonlyNote: "This is a demo or read-only, so nothing can be changed here.",
    newReqContextBannerTitle: "Goes along to the AI",
    newReqContextRulesSuffix: "rules",
    newReqContextDecisionsSuffix: "decisions",
    newReqContextBaselinesSuffix: "finished milestones",
    newReqContextDriftWarn:
      "Something serious is still open, “Context” shows what. Better settle it before you send something new.",
    newReqContextForceCheckbox: "I know, send it anyway",
    contextStaleServerError:
      "PlanLens for this project is still an older version and cannot do this. Stop it, run planlens again, then reload the page.",
    contextTabJournal: "Project log",
    contextRulesUnreadable:
      "The old rules file is damaged. These are the defaults, and they cannot be changed until it is repaired.",
    journalResumeTitle: "Where things stand",
    journalProgressLabel: "Done",
    journalNextStepLabel: "Next:",
    journalPendingDecisionsLabel: "Waiting for your decision",
    journalRepeatedFailuresLabel: "Commands that keep failing",
    journalAttemptUnconfirmed: "Dropped after a failure (unconfirmed)",
    journalDeliveryTitle: "Do the AI tools get all this?",
    journalDeliveryNotInstalled: "Not connected",
    journalDeliveryOutdated: "Needs an update",
    journalDeliveryNever: "Connected, nothing sent in the last 7 days",
    journalDeliveryUnsupported: "Can write to it, but gets nothing",
    journalDeliveryLast: "Last sent {time}",
    journalDeliveryRunHint: "Run in the project folder:",
    journalFilterAll: "All",
    journalFilterDecisions: "Decisions",
    journalFilterExperience: "What was tried",
    journalFilterProgress: "Progress",
    journalRefreshBtn: "Refresh",
    journalEmpty:
      "Nothing here yet. Decisions, accepted work and approaches that were given up will show up here.",
    journalOlderHidden:
      "{n} older records are not shown. Run `planlens memory list --all` to see them.",
    journalDecision: "Decision",
    journalDecisionInvalidated: "No longer counts",
    journalDecisionReworded: "The question was reworded, so this decision no longer counts",
    journalDecisionNodeRemoved: "Its milestone was removed",
    journalActionApprove: "Approved",
    journalActionReject: "Rejected",
    journalActionOverride: "Changed",
    journalAttemptFailed: "Did not work",
    journalAttemptPartial: "Partly worked",
    journalAttemptWorked: "Worked",
    journalLesson: "Lesson",
    journalMilestone: "Archived",
    journalAccepted: "Accepted",
    journalRework: "Sent back",
    journalSourceAgent: "by AI",
    journalResolvedBadge: "Solved later",
    journalWithdrawnBadge: "Withdrawn",
    journalWithdrawBtn: "Withdraw",
    journalWithdrawConfirmBtn: "Confirm withdrawal",
    journalWithdrawReasonPlaceholder: "Why is this no longer true? (optional)",
    journalWithdrawReasonLabel: "Withdrawn because:",
    journalRestoreBtn: "Restore",
    journalWithdrawnToast: "Withdrawn. AI will no longer be reminded of it.",
    journalRestoredToast: "Record restored",
    journalChangeDecisionBtn: "Change this decision",
    newReqRelatedTitle: "Something like this may be there already",
    newReqRelatedHint: "Only a reminder, you can still submit.",
    newReqRelatedUnavailable:
      "Whether this was done before cannot be checked right now. You can still submit.",
    newReqRelatedDelivered: "Already done",
    newReqRelatedInProgress: "In progress",
    newReqRelatedRework: "Was sent back",
    newReqRelatedFailed: "Tried, did not work",
    newReqRelatedLesson: "Lesson",
    newReqRelatedOutdated: "May be outdated",
    newReqRelatedElsewhere: "No longer in the plan",
    newReqRulesUnreadableWarn:
      "Some rules cannot be read, so the AI would work without them. Better repair that before you send this.",
    checksFailed: "Fails",
    checksCannotRun: "Cannot run",
    checksLacks: "Needs {names}, checks again once that is there",
    checksChanged: "Code changed",
    checksChangedFailed: "Code changed (failed before)",
    checksWillRerun: ", will run again",
    checksExamples: "Examples pass {passed}/{total}",
    checksEarlier: " (from before the change)",
    checksSelf: "Only self-tests pass",
    checksNotRun: "Not checked here yet",
    checksUnconfirmed: "Example not confirmed yet",
    checksElsewhere: "On branch {name}, not here yet",
    checksOtherBranch: "On another branch, not here yet",
    checksNone: "No checks",
    checksNotStarted: "Not started",
    checksExamplesChip: "Examples {passed}/{total}",
    ownerDecide: "Waiting for your decision",
    ownerLook: "Waiting for you to look",
    ownerLookAgain: "Redone, please look again",
    lookTitle: "How to look",
    ownerUnproven: "Changed, but no check can prove it",
    ownerBrought: "accepted according to the repository",
    ownerBroughtBack:
      "Sent back according to the repository, please confirm it on this computer: {note}",
    ownerUntouched: "Nobody has changed: {names}",
    ownerFails: "What fails: {names}",
    ownerUnchecked: "Done once its check passes",
    ownerNoCheck: "nobody says how to look either: the AI's turn",
    ownerHalfDone: "Half finished: {what}",
    ownerMarks: "{n} mark(s) like “{marker}” left in the code",
    ownerAccepted: "Accepted {date}",
    ownerChecked: "Checked, nothing to do for you",
    ownerChangedSince: "changed since",
    ownerChangedLately: "changed lately",
    ownerChangedAgo: "changed {ago}",
    ownerUpstreamBack: "something before it was sent back",
    ownerSentBack: "Sent back {date}, waiting for the AI",
    ownerChoiceChanged: "You changed a decision, waiting for the AI to follow it",
    ownerBlocked: "Held up by earlier work",
    ownerUnsaved: " (not saved yet)",
    ownerAnswered: "{n} answered, not saved yet",
    ownerTookBack: "Verdict withdrawn",
    exTitle: "Examples",
    exAddBtn: "Add an example",
    exConfirmAllBtn: "Confirm {n} together",
    exConfirmAllNote: "Each of them failed before the fix and passes now.",
    exPassed: "Passes",
    exUnstable: "Unstable result",
    exNotRun: "Not run yet",
    exElsewhere: "From {name}, has not passed on this branch yet",
    exOtherWorktree: "another worktree",
    exWaitingBadge: "Not confirmed",
    exSelfTestBadge: "Only a self-test",
    exCaughtBadge: "Caught this problem before",
    exStartsWith: "Starts the service: ",
    exExpected: "Should show",
    exNothing: "Nothing at all",
    exOnlyRuns: "Only checks that it runs to the end",
    exOnlyAnswers: "Only checks that it answers",
    exHas: "Has",
    exHasNot: "Must not have",
    exErrorHas: "Error output has",
    exExitCode: "Exit code {n}",
    exStatusCode: "Status {n}",
    exActual: "What it shows",
    exAsExpected: " (as it should)",
    exLastSeen: "What it showed last time",
    exBefore: "Before the fix",
    exNow: "Now",
    exMore: "More",
    exPrepare: "Runs first",
    exInput: "Input",
    exHeaders: "Request headers",
    exBody: "Request body",
    exRulesLabel: "Rules: ",
    exLastRun: "Last run: {time}",
    exBlocked: "The last try did not run: {why}",
    exAdviceFix: "The code needs fixing, not the example.",
    exAdviceRule: "A rule behind it has changed ({rules}), so the example may be out of date.",
    exAdviceSentBack:
      "You sent the work back since, so the example may show the old requirement. An AI proposes a new wording, or you change it yourself.",
    exAdviceAsked:
      "You asked for something else since: “{said}”. The example may show the old requirement. An AI proposes a new wording, or you change it yourself.",
    exAdviceUnconfirmed: "You have not confirmed it yet, so the example itself may be wrong.",
    exYouSaid: "You said: ",
    exOldWording: "As it is now",
    exNewWording: "As proposed",
    exUseNewBtn: "Use the new one",
    exKeepOldBtn: "Keep the old one",
    exConfirmBtn: "Confirm",
    exConfirmNote: "Once confirmed, this command runs by itself whenever the code changes.",
    exOnGuardNote: "It is on guard already. Once confirmed, breaking it turns the light red.",
    exManualOnly: "Only run it when I click",
    exWhyService: "Requests to a service only run by themselves once you confirm.",
    exWhyManual: "Does not run by itself, because you chose so.",
    exWhyTouches: "Does not run by itself: every run changes {files}.",
    exWhyWrites: "Does not run by itself: it changes the project file {files}.",
    exWhyNotRepeatable: "Does not run by itself: it cannot run twice in a row.",
    exWhyNeverAsked:
      "Nobody has run it on this computer yet. After you run it once, it also runs by itself.",
    exWhyNoGit:
      "Without git nobody can tell whether the code changed since, so it does not run by itself.",
    exErrors: "Error output",
    exOldBuild: "Nothing builds it first, so it may run an old version from {folder}/.",
    exEditBtn: "Edit",
    exDropBtn: "Remove",
    exDropConfirm: "Click again to remove",
    exRunBtn: "Run once",
    exRunning: "Running...",
    exNewTitle: "New example",
    exKindCommand: "Command",
    exKindHttp: "Web request",
    exFieldTitle: "What it watches over, in one sentence",
    exFieldRun: "Command",
    exFieldRequest: "Request, such as GET /api/orders",
    exFieldServe: "Command that starts the service",
    exFieldEquals: "Everything it should show, word for word",
    exFieldSilent: "It should show nothing at all",
    exFieldContains: "Or only what has to be in it (one per line)",
    exMoreOptions: "More options",
    exFieldPrepare: "What runs first, such as a build",
    exFieldHeaders: "Request headers (one per line, Name: value)",
    exFieldExcludes: "What must not be in it (one per line)",
    exFieldJson: "JSON it should answer with (fields you leave out do not matter)",
    exFieldStderr: "What has to be in the error output (one per line)",
    exFieldExitCode: "Exit code (0 if empty)",
    exFieldStatus: "Status code (200 if empty)",
    exFieldPort: "Fixed port, if the service ignores PORT",
    exFieldTimeout: "Seconds to wait at most (60 if empty)",
    exSaveNote: "Saving also confirms it.",
    exErrShape: "Not saved: something is missing or not written correctly.",
    exErrRequestPath:
      "Write only the path on the service itself, starting with /, such as /api/orders.",
    exErrSaysNothing: "Say what should come out. As it is, anything would pass.",
    exErrSecret:
      "It holds a password or key, so it was not saved. Write a name like $API_KEY instead; the value is filled in when it runs.",
    exErrStale: "It was changed after you looked at it. Check what it says now, then click again.",
    exErrUnchanged: "It already is that way.",
    exErrJson: "The JSON is not written correctly.",
    exNoneYet: "No example watches over it yet",
    exAskAiBtn: "Ask the AI to add one",
    exAskAiText:
      "Add an example for this milestone: use the command or request I would really use, write down everything it should show, and run it once.",
    exTouchingTitle: "These also cover its files",
    exAcceptWith: "Looks good (examples: {n})",
    exAcceptNote:
      "The ticked examples are confirmed as well. From then on they run by themselves whenever the code changes.",
    exAcceptChanged:
      "Not saved: these examples changed after you looked at them. Check what they say now, then save again.",
    exAcceptRefused: "Not saved, because the examples could not be confirmed: ",
    exGone: " (taken back)",
    oldRecordsTitle: "Old records",
    oldTryIt: "Command to try",
    rulesExamples: "Examples: {n}",
    rulesNoExamples: "No examples yet",
    deliveryRunExamplesBtn: "Run these examples",
    exNoOutput: "(nothing)",
    homeJustNow: "just now",
    homeFailsNow: "Fails now",
    homeDoubtful: "Fails, the AI's turn",
    homeNewWording: "New wording, pick one",
    homeLostRework: "Sent back, but no longer in the plan",
    homeLostReject: "Rejected, but no longer in the plan",
    homeTask: "The AI did not do it",
    homeTaskFeedback: "Your feedback for the AI",
    homeDiffers: "{title}: {why}",
    homeOwnCheck: "Its own check fails: {cmd}",
    homeMoreWrong: " (and {n} more)",
    homeTogether: "{name} and {more} more",
    homeOthers: "Also: {names}",
    homeExampleFails: "An example fails: {title}: {why}",
    homeMaybeOld: "May show the old requirement",
    homeNotByItself: "It does not run by itself, so run it to find out whether it is fixed.",
    homeFromTo: "Should show “{to}” instead of “{from}”.",
    homeQuestions: "{n} questions",
    homeYouAsked: "You asked for: {note}",
    homeDone: "Done ({n}{notes})",
    homeSelfOnly: ", {n} with self-tests only",
    homeUnchecked: ", {n} with no checks",
    homeRules: "Rules {n}",
    homeDeadEnds: "Dead ends {n}",
    homeExamples: "Examples {n}",
    rulesOneAtATime: "Finish the rule you are writing first",
    rulesMaybeBroken: "Maybe broken in {n} places",
    homeAndMore: "{first} and {more} more",
    homeShowRest: "Show {n} more",
    homeUnconfirmed: "Not confirmed",
    homeFilesLabel: "Files: ",
    hookCopied: "Copied",
    hookCursorNote:
      "Cursor cannot receive the rules by itself. Put these two lines into its rules, for example into AGENTS.md:",
    hookCursorLines:
      "Before you start, run `{command} resume --lang en` and follow the rules and the progress it prints.\nBefore you finish, run `{command} verify --lang en` and fix what fails.",
    homeNow: "Needs you",
    homeLater: "When you have time",
    homeModules: "Parts",
    homeOpenGroup: "In progress",
    homeWaitingGroup: "Not begun yet",
    homeUnfinishedGroup: "Not finished yet",
    homeOtherGroup: "Other parts",
    homeWholeProject: "The whole project",
    homeCodeUnreadable:
      "Git cannot read the code, so nobody can tell whether it changed, and nothing runs again by itself: {reason}",
    homeFilesUnreadable: "Git cannot read these, so changes in there go unnoticed: {files}",
    homeRulesTitle: "Rules in force",
    homeRulesFailed: "The rules could not be read: {why}",
    homeContextBtn: "Context: project log and what the AI is told",
    homeClosePanel: "Close",
    homeDetailsBtn: "Details",
    homeCompareBtn: "Compare",
    homeDecideBtn: "Decide",
    homeLookAgainBtn: "Look again",
    homeSendBackBtn: "Send back",
    homeRecommended: " (recommended)",
    homeSeenAllBtn: "Got them all",
    homeNoticedTitle: "Taken out after a failure. A dead end?",
    homeGuardsTitle: "Examples an AI wrote, already on guard",
    homeGuardsNote:
      "They run by themselves all the same. Once you confirm one, the light turns red when it breaks.",
    homeChecked: "Checked {ago}",
    homeCheckedBefore: "Checked {ago}, code changed since",
    homeStandingAgo: "As of {ago}: {text}",
    homeEmpty:
      "Nothing here yet. Keep working in the terminal as usual: what you ask for from now on, what did not work and the bugs that were fixed will show up here. When something finished breaks, this page turns red.",
    homeHooks:
      "To have your AI tools write this down and bring it along by themselves, run this once in the project folder:",
    homeFirstRule: "Write down a rule",
    homeManyFailing: "{n} finished things fail now",
    homeManyBroken: "{n} confirmed examples fail now",
    homeManyWordings: "{n} examples have a new wording to choose",
    homeManyTasks: "{n} things the AI did not do",
    homeManyDecisions: "{n} things wait for your decision",
    homeManyConflicts: "{n} rules have versions that disagree",
    homeManyLost: "{n} things were sent back but left the plan",
    homeManyReviews: "{n} things to look at",
    rerunBtn: "Check everything again",
    rerunAsk: "Runs {n} checks, which can take a while.",
    rerunLeftOut: " {n} more only run when you click them.",
    rerunStart: "Start",
    rerunRunning: "{done} of {all} done",
    rerunPassed: "All {all} checks passed",
    rerunFailed: "{n} of {all} checks did not pass",
    areaMenuLabel: "More for {name}",
    areaRename: "Rename",
    areaMerge: "Merge with another",
    areaMergeWith: "Merge with",
    areaReset: "Undo name and merge",
    areaNameLabel: "Name",
    areaChanged: "Files changed: {n}",
    baseTitle: "Existing code",
    baseNote: "what can be used today",
    baseFacts: "Files and commands",
    baseLoadFailed: "Could not read the project: {why}",
    baseChanged: "Files changed since the starting point: {n}",
    baseSeenBtn: "I have seen these changes",
    baseCommands: "Commands it already has",
    baseChangesFiles: "Changes files, so it cannot be a check",
    baseIsCheck: "Is a project check",
    baseMakeCheck: "Make it a project check",
    baseCheckTitle: "{command} runs to the end",
    baseCheckSet: "Done. It runs once right away.",
    basePackages: "{n} packages",
    baseHotFiles: "Changed most in the last 90 days",
    baseTimes: "{n}×",
    baseRuleFiles: "Rule files: left as they are, each AI tool reads its own",
    baseNewFolders: "New folders: ",
    baseUncovered:
      "{all} files, {n} of them on no card. A card grows wherever a rule or an example is written down.",
    basePlan: "A plan in Markdown",
    basePlanNote:
      "{path} (tasks: {n}) is not used by itself. To go on with it, run this in a terminal:",
    planOfferBtn: "Have an AI map what is built",
    planOfferNote:
      "An AI reads the code, the commits and the documents, and maps what can be used today, what is not finished and why, and what builds on what. It changes nothing.",
    planAgainBtn: "Draw it again",
    planOfferBusy: "An AI is reading the project, the map will show up by itself...",
    planLooking: "Looking for AI tools...",
    workTitle: "In work",
    workWaitingTitle: "Committed, not merged yet",
    workNote: "checks run by themselves once it is merged",
    workRunning: "in work right now",
    workWaiting: "committed, not merged yet",
    workBelongs: "part of {name}",
    workAlso: "also changes {names}",
    workNowhere: "on no part of the map",
    workAlsoChip: "also changed by others {ago}",
    workMore: "{n} more",
    workHomeless: "Also in work, on no part of the map: {names}",
    crewAsked: "You said: {text}",
    crewDone: "Done",
    crewFailed: "Failed",
    crewStopped: "Stopped halfway, without an answer",
    crewWaiting: "Not sent out yet",
    gapFiles: "New code that is not on the map: {names}",
    gapGone: "Code no longer where it was: {names}",
    gapChanged: "Changed a lot since, so the text may be wrong: {names}",
    gapWentOn: "Not finished then, and somebody went on with it: {names}",
    gapBtn: "Have an AI update the map",
    viewTabHome: "Home",
    cmdPaletteActionHome: "Go to Home",
    homeSavedWaiting:
      "Saved. A terminal is waiting for you: send it with the button at the top right.",
    homeAllSelfOnly: ", all with self-tests only",
    homeWhich: "“{a}” or “{b}”?",
    homeRanPassed: "Ran once more: it passes now",
    homeRanFailed: "Ran once more: it still fails",
    homeRulesHere: "Rules just for this part",
    planFile: "The plan file",
    errFileLine:
      "{file} cannot be read: near line {line} a comma, a quote or a bracket is missing or one too many.",
    errFileContent: "{file} cannot be read. Something in it is written the wrong way ({detail}).",
    errBadFolderName:
      '"{detail}" cannot be the name of a folder here. Use letters, digits, dots, - and _, and no spaces.',
    errFolderExists:
      "This folder is there already: {detail}. Choose another name, or add it as an existing project.",
    errFolderMissing: "There is no such folder: {detail}",
    errServiceNotStarted: "PlanLens did not start in that folder: {detail}",
    errNoAnswer: "{detail} does not answer right now. It may be busy, so try again in a moment.",
    errProjectNotRunning:
      "PlanLens does not run for this project any more. Add the project again to look at it.",
    errOrcaFailed: "Orca did not do it: {detail}",
    errNothingToSeal: "There is nothing to archive: no finished milestone is waiting for it.",
    errPlanInWork: "An AI is at it already: {detail}. Wait until it is done.",
    errCommitFailed: "Nothing was committed. Git says: {detail}",
    errNothingToCommit: "There is nothing to commit: no file has changed.",
    errRunnerUnavailable: "{detail} cannot be started here. It may not be installed.",
    errBadModel: '"{detail}" is not a model name that can be used.',
    errCheckTooSlow: "Stopped, because there was no result after {detail} minutes.",
    errStateFailed: "Its state cannot be read ({detail}).",
    offline: "PlanLens on this computer cannot be reached.",
    ownService: "PlanLens on this computer",
    errOtherProject: 'This address belongs to another project now: "{detail}".',
    staleShown: "What you see below is from before ({ago}).",
    staleStart: "Run planlens in the project folder, and the page goes on by itself.",
    staleRepair: "Let an AI repair it, and the page goes on by itself.",
    staleWait: "The page goes on by itself once it is back.",
    staleOther:
      "Below is still the old project as it was ({ago}). It cannot be changed here any more. Copy what you did not save, then",
    staleOpenOther: 'open "{name}"',
    checkNotRun: "The check could not be run: ",
    loadBack: "Back to the first project",
    fleetNoAnswer: "No answer",
    fleetUnreadable: "Cannot be read",
    fleetNoAnswerWhy:
      "Its PlanLens does not answer, it may be busy. Whether something waits for you there is not known right now.",
    fleetUnknown: "{n} could not be asked",
    fleetQueueUnknown: "Whether something waits for you in {names} is not known right now.",
    runnerFromRepo: "from this repository",
    runnerRuns: "What it runs:",
    runnerLeftOut:
      "Left out, because it came with this repository under a name that is taken: {names}",
    checkingNow: "Checking by itself: {name}",
    nothingToSave: "There is nothing to save.",
  },
  zh: {
    pageTitle: "PlanLens",
    languageSwitcherLabel: "界面语言",
    loadingWorkbench: "正在读取项目...",
    unableToLoadTitle: "项目没读出来",
    retry: "重试",
    demoBadge: "演示",
    detachedHead: "没有分支",
    baseRefLiteralWarning:
      "计划还没定下改动从哪个提交算起，提交过的改动看不出来。再运行一次 planlens init 就定好了。",
    baseRefBadWarning: "和起点 {ref} 比较不了，改动可能列不全。",
    sseLive: "有变化会自己更新",
    sseConnecting: "正在连接",
    sseStreamTitlePrefix: "这个页面",
    unsavedChanges: "有没保存的内容",
    dismissNotification: "关闭通知",
    checkPassed: "“{title}”查了一次，过了",
    checkFailed: "“{title}”查了一次，没过",
    checkStillFails: "“{title}”又查了一次，还是没过",
    verifyModalTitle: "跑之前，先看一眼命令",
    verifyModalDesc: "它是“{title}”的检查，会在项目文件夹里跑。同一条命令只问一次。",
    verifyModalCloseLabel: "关闭",
    verifyModalExactCmd: "命令",
    cancel: "取消",
    runCommand: "跑一次",
    driftModalCloseLabel: "关闭",
    loadingDiff: "正在读取改动...",
    couldNotLoadDiffPrefix: "改动没读出来：",
    copyModalTitle: "复制给 AI",
    copyModalDescPrefix: "浏览器不让自动复制。按 ",
    copyModalDescSuffix: " 复制下面的文字。",
    copyModalCloseLabel: "关闭",
    done: "完成",
    exitCodePrefix: "退出码",
    noOutputCaptured: "（没有输出）",
    noDiffLines: "这个文件没有能显示的改动。",
    riskHigh: "高风险",
    riskMedium: "中风险",
    riskLow: "低风险",
    fileStatusAdded: "新增",
    fileStatusDeleted: "删除",
    fileStatusUntracked: "新文件",
    fileStatusModified: "修改",
    assumptionStaleTooltip: "你回答之后，问题换了说法",
    assumptionStaleBadge: "问题变了",
    assumptionUnsavedBadge: "还没保存",
    decisionApproved: "已同意",
    decisionOverridden: "已改选",
    decisionRejected: "已驳回",
    recommendedPrefix: "推荐：",
    actionApprove: "同意",
    actionOverride: "改选",
    actionReject: "驳回",
    selectReplacementOption: "改成哪个：",
    specifyOverrideChoice: "改成什么：",
    recommendedTag: "推荐",
    enterPreferredBehavior: "写下你想要的...",
    noteLabelPrefix: "补充说明",
    notePlaceholderActive: "有话要交代吗？（选填）",
    notePlaceholderInactive: "先选一个，再写补充说明",
    verifyDisabledDemo: "演示模式，不跑命令",
    verifyDisabledReadonly: "只读模式，不跑命令",
    verifyDisabledNoCmd: "它没有自己的检查",
    inputBefore: "之前",
    outputAfter: "之后",
    section2Title: "要你拍板的问题",
    generalNotesLabel: "总备注（和你的反馈一起发给 AI）",
    generalNotesPlaceholder: "对整个项目想说的话...",
    matchedGitFilesTitle: "改过的文件",
    noMatchedFiles: "它的文件还没有改动。",
    honestyScanTitle: "代码里留下的记号",
    zeroWarnings: "没有",
    warningSingularSuffix: "处",
    warningPluralSuffix: "处", // planlens-ignore
    latestEvidenceTitle: "最近一次检查",
    runningVerify: "在跑...",
    runVerifyCmd: "跑一次检查",
    terminalWaitingPrefix: "有终端在等你（",
    terminalWaitingSuffix: "）",
    terminalReady: "没有终端在等你",
    confirmSendToTerminalCta: "保存并发给终端",
    sendingToTerminal: "正在保存...",
    toastConfirmedDemo: "演示模式：什么都没存，只告诉了正在等的终端",
    toastPromptCopied: "已复制，粘给 AI 就行",
    liveStreamWaiting: "在跑，还没有输出...",
    scopeRebaseBtn: "从现在的代码重新算起",
    toastScopeAcceptedPrefix: "已归进计划：",
    toastScopeRebasedPrefix: "已从现在的代码重新算起，起点 ",
    humanNeedsDecision: "等你拍板",
    humanNeedsRework: "打回了，等 AI 重做",
    humanBlockedUpstream: "被上游卡住",
    humanInProgress: "进行中",
    humanReadyForReview: "等你看",
    humanAccepted: "已验收",
    humanChecked: "做完了",
    humanExisting: "已有",
    humanUnfinished: "做了一半",
    humanWaiting: "未开始",
    lifecycleStagePlan: "等你拍板",
    lifecycleStageBuild: "进行中",
    lifecycleStageVerify: "等你看",
    lifecycleStageDone: "做好了",
    lifecycleStageWaiting: "未开始",
    lifecycleLayerLabel: "步骤",
    lifecycleBarTooltip: "你先拍板，AI 去做，做完你来看",
    blueprintGoalPrefix: "总目标：",
    dagUpstreamBadge: "↑ 上游",
    dagDownstreamBadge: "↓ 下游",
    lineageCardTitle: "来历和经过",
    lineageOriginLabel: "从哪来",
    lineageOriginKindGoal: "项目的目标",
    lineageOriginKindDecision: "一个决定",
    lineageOriginKindRequirement: "一个需求",
    lineageOriginKindDependency: "别的里程碑要用",
    lineageOriginFallbackGoal: "从项目的目标拆出来的",
    lineageUpstreamLabel: "要先做好",
    lineageUpstreamNone: "不用等别的",
    lineageDownstreamLabel: "做好后才能做",
    lineageDownstreamNone: "没有别的在等它",
    lineageTimelineLabel: "经过",
    timelineKindOrigin: "写进计划",
    timelineKindDecision: "拍板",
    timelineKindReject: "驳回",
    timelineKindCode: "代码改了",
    timelineKindVerifyPass: "检查通过",
    timelineKindVerifyFail: "检查没过",
    timelineKindRework: "打回",
    timelineKindAccepted: "验收",
    copyToAgentBtn: "复制给 AI",
    copySaveFirst: "保存并复制给 AI",
    copyNotSaved: "你的反馈没保存成功，所以没有复制。",
    diffWrapLines: "自动换行",
    iterationDeliveredBadge: "已交付",
    iterationExpandBtn: "展开",
    iterationNodesCountSuffix: " 个里程碑",
    iterationArchiveBtn: "封存做完的",
    iterationArchivingBtn: "正在封存...",
    iterationArchivedToastPrefix: "已封存：",
    iterationFoldAllBtn: "收起已交付的",
    reworkedHealedNotePrefix: "等你复看。你上次提的要求：",
    reworkSourceBadge: "打回的",
    verifyFilterWarningLabel: "这条检查只挑了一部分测试跑，可能漏掉别的",
    reworkDetailSignoffPrefix: "你打回了",
    reworkDetailSignoffEmpty: "你打回了，没写原因",
    reworkDetailOverridePrefix: "你改选了",
    reworkDetailRejectPrefix: "你驳回了",
    reworkDetailUpstreamPrefix: "上游「",
    reworkDetailUpstreamSuffix: "」打回了，它也要跟着改",
    fleetActiveTitle: "所有项目",
    fleetCurrentBadge: "当前",
    fleetNeedsAttentionSuffix: "件事等你",
    fleetQuietSection: "没有事等你的",
    fleetNotifyToggle: "有事提醒我",
    fleetNotifyActive: "有事会提醒你",
    fleetNotifyTitle: "页面不在眼前时，有新的事等你就弹出系统通知",
    attentionAllClear: "没有事等你",
    impactedBadge: "受影响",
    consequencePreviewTitle: "选了会怎样",
    consequenceBefore: "现在",
    consequenceAfter: "选它以后",
    consequencePros: "好处",
    consequenceCons: "代价",
    consequenceAffectedNodes: "会影响：",
    consequenceExtraFiles: "还要改这些文件：",
    consequenceUseOption: "就选它",
    signoffAcceptedBtn: "没问题",
    signoffReworkBtn: "打回重做",
    signoffReworkPlaceholder: "哪里要改？",
    signoffDownstreamWarning: "这些也会受影响：",
    signoffReworkReasonsTitle: "为什么要重做",
    signoffClearBtn: "撤销",
    signoffTakeBackYes: "收回验收",
    signoffTakeBackNo: "收回打回",
    signoffTakeBackHint: "保存后就当没说过，写的话也不再发给 AI。",
    ciFailLabel: "没过",
    viewTabMap: "依赖关系图",
    focusDriftNotice: "个计划外的文件改动",
    focusDriftInspectBtn: "查看",
    techDetailsDrawerTitle: "技术细节（文件、改动、检查、备注）",
    outcomesTitle: "用的人会看到什么变化",
    nextAttentionItemBtn: "下一项 →",
    scopeDriftModalTitle: "计划外的文件改动",
    scopeDriftAllFilesLabel: "文件",
    scopeDriftExplainLoading: "正在看它为什么改...",
    scopeDriftCausedByLabel: "怎么来的",
    scopeDriftReasonLabel: "为什么改",
    scopeDriftReferencedByLabel: "哪些文件用到它",
    scopeDriftSuggestedNodeLabel: "为什么建议它",
    scopeDriftTargetNodeLabel: "归到哪个里程碑",
    scopeDriftAcceptTargetBtn: "归进去",
    scopeDriftShowRawDiffBtn: "看改了什么",
    scopeDriftHideRawDiffBtn: "收起改动",
    saveFeedbackShortCta: "保存反馈",
    mapTitle: "依赖关系图",
    viewTabFleet: "所有项目",
    fleetProjects: "项目",
    fleetBroken: "坏了",
    fleetOpenItemBtn: "去处理",
    fleetOpenWorkspaceBtn: "打开",
    fleetDetachBtn: "移出",
    fleetDetachConfirmBtn: "确认移出",
    fleetDetachTitle: "从 PlanLens 移出：只关掉它在本机的服务，项目文件都不动",
    fleetDetachingBtn: "正在移出...",
    fleetDetachToastOk: "已移出，项目文件没动：",
    fleetDetachSelfStoppedToast: "这个项目的 PlanLens 关掉了，项目文件没动。",
    fleetDetachToastErr: "没移出成：",
    fleetWorkerWaitingBadge: "有终端在等你",
    fleetProgressSuffix: "做完",
    newRequestBtn: "新需求",
    newRequestModalTitle: "提新需求",
    newRequestModalSubtitle: "写清你想看到什么，再选一个 AI 去做。",
    newRequestWorkspaceLabel: "哪个项目",
    newRequestTitleLabel: "要什么，一句话",
    newRequestTitlePlaceholder: "例如：短链可以自己起名",
    newRequestOutcomeLabel: "做好以后应该是什么样",
    newRequestOutcomePlaceholder:
      "例如：打开自己起名的短链，能跳到原来的网址；名字被人用了，就提示换一个。",
    newRequestDependsLabel: "接在哪些里程碑后面（选填）",
    newRequestDependsAutoHint: "不选就自动找相关的",
    newRequestRelationLabel: "和已有的里程碑是什么关系",
    newRequestRelationAuto: "自动判断",
    newRequestRelationExtends: "功能增强",
    newRequestRelationDepends: "前置依赖",
    newRequestRelationFixes: "问题修复",
    newRequestRelationParallel: "独立并行",
    newRequestRelationNotePlaceholder: "补一句说明（选填）",
    newRequestEdgePreviewPrefix: "图上会这样连：",
    newRequestEdgePreviewParallel: "单独一个，不接在别的后面",
    sharedFilesUpdatedNoticePrefix: "和它共用的文件后来被别的里程碑改过：",
    sharedFilesRegressionVerifyBtn: "跑一次检查",
    newRequestRunnerLabel: "让哪个 AI 做",
    newRequestRunnerHint: "想加别的，写进 ~/.planlens/runners.json",
    newRequestRunnerAvailable: "可以用",
    newRequestRunnerUnavailable: "用不了",
    newRequestRunnerTerminalLive: "正在等",
    newRequestSubmitBtn: "提交",
    newRequestSubmittingBtn: "正在提交...",
    requestsStripTitle: "提过的需求",
    requestStatusQueued: "还没人做",
    requestStatusDispatched: "已派出",
    requestStatusRunning: "在做",
    requestStatusDone: "AI 已停下",
    requestStatusFailed: "没做成",
    launchProjectBtn: "添加项目",
    launchModalTitle: "添加项目",
    launchModalSubtitle: "把这台电脑上的文件夹加进来，或者新建一个。",
    launchTabOrcaAttach: "已有的项目",
    launchTabOrcaNew: "新的 Orca 工作区",
    launchTabLocalNew: "新的空项目",
    launchOrcaUnavailable: "Orca 没在运行。不用它也行：上面直接选文件夹，或者建一个新的空项目。",
    launchOrcaMissing: "Orca 没在运行，这里现在用不了。“已有的项目”和“新的空项目”不用它也行。",
    launchLocalAttachTitle: "选一个文件夹",
    launchLocalAttachDesc: "有没有 git、用不用 Orca 都行。",
    launchLocalAttachPlaceholder: "/path/to/your-project 或 ~/projects/my-app",
    launchLocalBrowseBtn: "选文件夹",
    launchLocalBrowsingBtn: "正在选...",
    launchLocalBrowseUnsupported: "这里打不开选择窗口，把文件夹的完整路径粘进来就行。",
    launchOrcaSectionTitle: "Orca 里的工作区",
    launchOrcaNoWorktrees: "没有找到。",
    launchOrcaSearchPlaceholder: "按名字、分支或路径找...",
    launchOrcaAttachedBadge: "已添加",
    launchOrcaOpenExistingBtn: "打开",
    launchOrcaAttachBtn: "添加",
    launchOrcaAttachingBtn: "正在添加...",
    launchRepoLabel: "哪个仓库",
    launchWorktreeNameLabel: "名字",
    launchWorktreeNamePlaceholder: "例如：feat-billing-api",
    launchProjectTitleLabel: "在这里显示的名字",
    launchProjectGoalLabel: "目标（选填）",
    launchProjectGoalPlaceholder: "最后要做成什么样？",
    launchInitialAgentLabel: "顺便启动一个 AI（选填）",
    launchInitialAgentNone: "先不启动",
    launchInitialPromptLabel: "给它的第一句话（选填）",
    launchInitialPromptPlaceholder: "比如：先读 README，再说说你的打算",
    launchParentDirLabel: "放在哪个文件夹里",
    launchFolderNameLabel: "文件夹名",
    launchCreateSubmitBtn: "创建",
    launchCreatingBtn: "正在创建...",
    launchToastReady: "项目加好了：",
    orcaTerminalsOpen: "开着 {n} 个终端",
    orcaFocusBtn: "在 Orca 里打开",
    terminalCloseBtn: "关闭终端",
    terminalClosingBtn: "正在关...",
    terminalClosedBadge: "终端已关",
    terminalReapedToastPrefix: "关掉了 ",
    terminalReapedToastSuffix: " 个验收过的 Orca 终端",
    terminalManualClosedToast: "它的 Orca 终端关掉了。",
    terminalCloseFailedToast: "终端没关成：",
    orcaFocusedToast: "已在 Orca 里打开：",
    newRequestRunnerOrcaBadge: "在 Orca 里开",
    dispatchSectionTitle: "谁来做",
    dispatchOpenBtn: "派给 AI",
    dispatchRetryBtn: "重新派一次",
    dispatchSubmitBtn: "派出去",
    dispatchSubmittingBtn: "正在派...",
    dispatchAnywayBtn: "还是要派",
    unsavedWarn: "你写的内容还没保存。",
    unsavedKeep: "继续编辑",
    unsavedDiscard: "不保存，丢掉",
    reviewSaved: "你的反馈已保存。",
    newRequestSaved: "：需求已记下。",
    dispatchWaiting: "已交给正在等待的终端。",
    dispatchSent: "已启动 {name} 去做。",
    dispatchInbox: "只存进了需求箱，还没有 AI 开始做。",
    dispatchNobody: "还没有 AI 开始改。",
    dispatchBlocked: "没有派给 AI：项目规矩读不出来（{reason}）。",
    dispatchFailed: "{name} 没启动成功：{reason}",
    dispatchNotSaved: "你的反馈没保存成功，所以没有派。",
    dispatchSaveAndSendBtn: "先存反馈，再派出去",
    saveBusy: "没保存：这会儿正在写别的内容。你写的字还在，稍等一下再点一次。",
    saveNotRecorded: "没保存：这次的结论没能记下来。你写的字还在，请再试一次。",
    saveFailedPrefix: "没保存，字还在：",
    saveConflict: "没保存：下面这些在你动笔之后被改过。你写的还在，再点一次保存就用你的。",
    conflictNotes: "总备注现在是：",
    conflictEmpty: "（空）",
    conflictNow: " 现在的结论是：",
    conflictNoVerdict: "还没有结论",
    conflictKept: "沿用 AI 的选择",
    conflictReworded: "：问题换了说法，看看你的回答还合不合适。",
    conflictGone: "：已经不在计划里了，没有保存。你写的先留在下面。",
    homelessTitle: "下面这些没法保存，因为对应的内容已经不在计划里了",
    homelessCopyBtn: "复制",
    homelessDropBtn: "不要了",
    nodeGone: "“{title}”已经不在计划里了。",
    lostHandledBtn: "已处理",
    rulesErrConflict: "这条规矩有两个版本，请选一个。",
    rulesNotForTooLong: "太长了：“不适用于”最多 1,000 字。",
    dispatchExtraPlaceholder: "还有要交代的吗？（选填）",
    runnerModelLabel: "用哪个模型",
    runnerModelDefaultOption: "它自己的默认模型",
    runnerModelCustomOption: "别的模型...",
    runnerModelCustomPlaceholder: "模型的名字，比如 claude-sonnet-5-6",
    runnerModelHint: "每个 AI 分别记住",
    runnerModelDefaultBadge: "默认",
    dispatchFeedbackBtn: "派给 AI 去改",
    dispatchOutputToggle: "它的输出",
    timelineKindDispatch: "派给 AI",
    allDoneBannerTitle: "里程碑都做完了",
    allDoneBannerBtn: "去交付 →",
    deliveryStageLabel: "交付",
    deliveryOpenBtn: "交付",
    deliveryModalTitle: "交付",
    deliveryModalSubtitle: "看看还差什么，把改动提交下来，再开始下一轮。",
    deliveryChecklistTitle: "还差什么",
    deliveryCheckDone: "做完的",
    deliveryCheckVerified: "检查通过的",
    deliveryCheckBlockers: "还没解决的",
    deliveryCheckBlockersClear: "没有",
    deliveryCheckUncommitted: "没提交的文件",
    deliveryReadyBadge: "可以交付",
    deliveryNotReadyBadge: "还不能交付",
    deliveryVerifyAllBtn: "跑一遍里程碑的检查",
    deliveryCommitSectionTitle: "提交改动",
    deliveryCommitSafetyBadge: "只存在这台电脑上，不推送，不合并",
    deliveryCommitMessageLabel: "提交说明",
    deliveryCommitSubmitBtn: "提交",
    deliveryCommitAnywayBtn: "还是要提交",
    deliveryDoubtsTitle: "还没有提交，先看一眼：",
    deliveryNewFiles: "还没有提交。你打开以后，又有文件改了：{names}。看一眼清单，再点一次提交。",
    deliveryKeptBase: "起点没动。{why}",
    deliveryCommitSubmittingBtn: "正在提交...",
    deliveryCommitCleanNote: "改动都提交了。",
    deliveryCommitToastOk: "已提交：",
    deliveryCopySummaryBtn: "复制交付说明",
    deliveryCopySummaryToastOk: "交付说明已复制",
    deliveryNextRoundBtn: "开始下一轮",
    deliveryNextRoundToastOk: "新一轮开始了，改动从现在的代码算起",
    deliveryMoreFilesSuffix: "个文件",
    themeSwitchToLight: "换成浅色",
    themeSwitchToDark: "换成深色",
    themeNameDark: "深色",
    themeNameLight: "浅色",
    cmdPaletteOpenLabel: "找里程碑、项目或操作",
    cmdPalettePlaceholder: "找里程碑、项目或操作...",
    cmdPaletteEmpty: "没有找到。",
    cmdPaletteGroupActions: "操作",
    cmdPaletteGroupNodes: "里程碑",
    cmdPaletteGroupWorkspaces: "项目",
    cmdPaletteActionFleet: "去“所有项目”",
    cmdPaletteActionMap: "去“依赖关系图”",
    cmdPaletteActionTheme: "换成深色或浅色",
    cmdPaletteActionLang: "换语言（中文 / EN）",
    cmdPaletteActionNewReq: "提新需求",
    cmdPaletteActionDelivery: "交付",
    cmdPaletteActionNextAttention: "看下一件等你的事",
    cmdPaletteHintNavigate: "选择",
    cmdPaletteHintSelect: "打开",
    cmdPaletteHintClose: "关闭",
    canvasZoomIn: "放大",
    canvasZoomOut: "缩小",
    canvasFitView: "看全图",
    canvasResetZoom: "原始大小",
    canvasLegendUpstream: "上游",
    canvasLegendDownstream: "下游",
    canvasLegendImpact: "受影响",
    canvasFilesChipSuffix: "个文件改过",
    canvasPendingChipSuffix: "个问题",
    contextTitle: "上下文",
    contextSubtitle: "AI 开工时知道些什么，项目里发生过什么。",
    contextTabFindings: "要留意的",
    contextTabPacket: "发给 AI 的内容",
    journalNoteOnce: "仅本次有效",
    journalNoteStanding: "以后一直有效",
    noteOnceLabel: "仅本次有效",
    noteOnceHint: "不勾的话，以后每次都会发给 AI，直到你收回它。",
    signoffAcceptNotePlaceholder: "有话要交代吗？（选填）",
    rulesRecentTitle: "AI 改过的规矩",
    rulesConflictBadge: "两版对不上",
    rulesVersionN: "第 {n} 版",
    rulesMergeBtn: "合成一条",
    rulesNewBadge: "新增",
    rulesLeftPlanBadge: "问题已不在计划里",
    rulesLeftPlanNote: "计划里已经没有这个问题，或者换了说法。你当时的选择仍然有效，不需要就作废。",
    rulesRetiredBadge: "作废",
    rulesBefore: "改之前",
    rulesAfter: "改之后",
    rulesMergedLabel: "并进来的原话：",
    rulesSeenBtn: "知道了",
    rulesUndoBtn: "撤回",
    rulesEditBtn: "改一句",
    rulesForgottenTitle: "可能漏记了",
    rulesKeepBtn: "记成规矩",
    rulesDismissBtn: "不用记",
    rulesAddBtn: "加一条",
    rulesEmpty: "还没有规矩。",
    rulesUnsortedBadge: "你的原话，待整理",
    rulesFromRepository: "跟着仓库来的，不是你定的",
    rulesChangeBtn: "修改",
    rulesRetireBtn: "作废",
    rulesRetireConfirm: "再点一次作废",
    rulesGoneTitle: "不再生效的",
    rulesMergedInto: "已并进别的规矩",
    rulesPathsLabel: "管哪些文件：",
    rulesWholeProject: "整个项目",
    rulesNotForLabel: "不适用于：",
    rulesForbidLabel: "禁用词：",
    rulesTextLabel: "规矩内容",
    rulesCharsLeft: "还能写 {n} 个字",
    rulesPathsInput: "管哪些文件（用逗号隔开，不填就是整个项目）",
    rulesNotForInput: "不适用于（选填）",
    rulesForbidInput: "禁用词（一行一个，选填）",
    rulesSaveBtn: "保存",
    rulesUnsavedTitle: "你刚才写的内容",
    rulesNowReads: "现在的内容是：",
    rulesDoneToast: "已完成",
    rulesDeadEndsTitle: "死胡同",
    rulesDeadEndText: "试过的做法",
    rulesDeadEndReason: "为什么不行",
    rulesDeadEndFiles: "相关文件（选填）",
    rulesDeadEndAdd: "记下来",
    rulesConfirmBtn: "确实不行",
    rulesOldTitle: "以前留下的经验（还没整理）",
    rulesConvertBtn: "转成规矩",
    rulesArchiveBtn: "归档",
    rulesErrEmpty: "内容还是空的。",
    rulesErrTooLong: "太长了，请改短一点。",
    rulesErrBadPath: "文件路径写得不对，请填项目里的路径。",
    rulesErrBadForbid: "有个禁用词写法不对。",
    rulesErrUnknown: "这一条已经不在了，已换成最新内容。",
    rulesErrStale: "刚被别人改过，请看最新内容再保存。",
    rulesErrReplaced: "这条已经并进别的规矩了，请改那一条。",
    rulesErrUnchanged: "内容没有变化，或者已经有一条一样的。",
    rulesErrNoPrevious: "没有更早的版本可以退回了。",
    rulesErrUnreadable: "记录文件读不出来，这次没有保存。",
    rulesErrBusy: "另一处正在保存，请稍等再试。",
    rulesErrSecret: "禁用词里有这个项目的密码或密钥，没有保存。",
    contextNoFindings: "没有要留意的。",
    contextJumpToNodeBtn: "看这个里程碑",
    contextSerious: "要紧",
    ruleViolationsNotice: "新加的代码可能没照规矩做",
    ruleUncheckedLabel: "写法太慢，没查完",
    contextSettingsTitle: "设置",
    contextAutoInjectLabel: "派活给 AI 时，带上规矩、进度和相关的里程碑",
    contextTokenBudgetLabel: "最多带多少 token",
    contextDriftPolicyLabel: "有要紧的问题时派新需求",
    contextDriftPolicyWarn: "提醒我，但照样能派",
    contextDriftPolicyBlock: "先拦下，我确认了才派",
    contextSaveBtn: "保存设置",
    contextSavingBtn: "正在保存...",
    contextSavedToast: "设置已保存",
    contextTargetLabel: "派给 AI 的是",
    contextTargetNew: "新需求",
    contextSize: "约 {n} token，最多带 {max}",
    contextSizeCut: "约 {n} token，最多带 {max}，放不下的精简过",
    contextReadonlyNote: "演示或只读模式，这里改不了。",
    newReqContextBannerTitle: "会一起发给 AI",
    newReqContextRulesSuffix: "条规矩",
    newReqContextDecisionsSuffix: "个决定",
    newReqContextBaselinesSuffix: "个做好的里程碑",
    newReqContextDriftWarn: "有要紧的问题还没解决，“上下文”里能看到。最好先解决，再派新需求。",
    newReqContextForceCheckbox: "我知道，还是要派",
    contextStaleServerError:
      "这个项目的 PlanLens 还是旧版本，做不了这个。关掉它，再运行一次 planlens，然后刷新页面。",
    contextTabJournal: "开发日志",
    contextRulesUnreadable: "旧规则文件坏了，这里显示的是默认值，修好之前不能改。",
    journalResumeTitle: "做到哪了",
    journalProgressLabel: "做完",
    journalNextStepLabel: "下一步：",
    journalPendingDecisionsLabel: "等你拍板",
    journalRepeatedFailuresLabel: "反复失败的命令",
    journalAttemptUnconfirmed: "失败后撤掉的做法（待确认）",
    journalDeliveryTitle: "AI 工具收到这些了吗",
    journalDeliveryNotInstalled: "没接上",
    journalDeliveryOutdated: "需要更新",
    journalDeliveryNever: "接上了，最近 7 天没发过",
    journalDeliveryUnsupported: "只会记，收不到",
    journalDeliveryLast: "上次发给它：{time}",
    journalDeliveryRunHint: "在项目文件夹里运行：",
    journalFilterAll: "全部",
    journalFilterDecisions: "决定",
    journalFilterExperience: "试过的和经验",
    journalFilterProgress: "进度",
    journalRefreshBtn: "刷新",
    journalEmpty: "还没有记录。拍板、验收和放弃过的做法会出现在这里。",
    journalOlderHidden: "还有 {n} 条更早的记录未显示，可运行 `planlens memory list --all` 查看。",
    journalDecision: "决定",
    journalDecisionInvalidated: "已经不算了",
    journalDecisionReworded: "问题换了说法，原来的决定不算了",
    journalDecisionNodeRemoved: "它的里程碑已经删了",
    journalActionApprove: "同意",
    journalActionReject: "驳回",
    journalActionOverride: "改选",
    journalAttemptFailed: "没成功",
    journalAttemptPartial: "部分有效",
    journalAttemptWorked: "有效",
    journalLesson: "经验",
    journalMilestone: "已封存",
    journalAccepted: "验收",
    journalRework: "打回",
    journalSourceAgent: "AI 记录",
    journalResolvedBadge: "后来已解决",
    journalWithdrawnBadge: "已作废",
    journalWithdrawBtn: "作废",
    journalWithdrawConfirmBtn: "确认作废",
    journalWithdrawReasonPlaceholder: "为什么不再成立？（可不填）",
    journalWithdrawReasonLabel: "作废原因：",
    journalRestoreBtn: "恢复",
    journalWithdrawnToast: "已作废，之后不会再提醒 AI",
    journalRestoredToast: "已恢复这条记录",
    journalChangeDecisionBtn: "去改这个决定",
    newReqRelatedTitle: "以前可能做过类似的",
    newReqRelatedHint: "只是提醒，不影响提交。",
    newReqRelatedUnavailable: "现在查不了以前有没有做过，不影响提交。",
    newReqRelatedDelivered: "已做过",
    newReqRelatedInProgress: "进行中",
    newReqRelatedRework: "被打回过",
    newReqRelatedFailed: "试过没成功",
    newReqRelatedLesson: "经验",
    newReqRelatedOutdated: "可能已过期",
    newReqRelatedElsewhere: "已经不在计划里",
    newReqRulesUnreadableWarn: "有的规矩读不出来，现在派的话 AI 拿不到。最好先修好再派。",
    checksFailed: "没通过",
    checksCannotRun: "跑不起来",
    checksLacks: "还缺 {names}，装好后自动再查",
    checksChanged: "代码已变",
    checksChangedFailed: "代码已变（上次没过）",
    checksWillRerun: "，等重跑",
    checksExamples: "例子通过 {passed}/{total}",
    checksEarlier: "（改动前的结果）",
    checksSelf: "只有自测通过",
    checksNotRun: "还没在这里查过",
    checksUnconfirmed: "例子还没确认",
    checksElsewhere: "在 {name} 分支上，这里还没有",
    checksOtherBranch: "在别的分支上，这里还没有",
    checksNone: "没有检查",
    checksNotStarted: "未开始",
    checksExamplesChip: "例子 {passed}/{total}",
    ownerDecide: "等你拍板",
    ownerLook: "等你看",
    ownerLookAgain: "已重做，等你复看",
    lookTitle: "怎么看",
    ownerUnproven: "改过了，没有检查能证明",
    ownerBrought: "仓库里记着验收过",
    ownerBroughtBack: "仓库里记着打回过，等你在这台电脑上确认：{note}",
    ownerUntouched: "还没动过：{names}",
    ownerFails: "没过的是：{names}",
    ownerUnchecked: "检查通过就算做完",
    ownerNoCheck: "也没写怎么看，轮到 AI 补",
    ownerHalfDone: "做了一半：{what}",
    ownerMarks: "代码里有 {n} 处“{marker}”这类记号",
    ownerAccepted: "{date} 验收过",
    ownerChecked: "程序查过，不用你看",
    ownerChangedSince: "之后改过",
    ownerChangedLately: "最近改过",
    ownerChangedAgo: "{ago}改过",
    ownerUpstreamBack: "上游打回中",
    ownerSentBack: "{date} 打回，等 AI 重做",
    ownerChoiceChanged: "你改了决定，等 AI 照着改",
    ownerBlocked: "被上游卡住",
    ownerUnsaved: "（还没保存）",
    ownerAnswered: "答了 {n} 个，还没保存",
    ownerTookBack: "收回了原来的结论",
    exTitle: "例子",
    exAddBtn: "加一条",
    exConfirmAllBtn: "一起确认 {n} 条",
    exConfirmAllNote: "这几条修之前都没过，现在都过了。",
    exPassed: "通过",
    exUnstable: "结果不稳定",
    exNotRun: "还没跑过",
    exElsewhere: "来自 {name}，还没在这个分支通过过",
    exOtherWorktree: "别的工作区",
    exWaitingBadge: "还没确认",
    exSelfTestBadge: "只算自测",
    exCaughtBadge: "抓到过这个问题",
    exStartsWith: "先启动服务：",
    exExpected: "应该看到",
    exNothing: "什么都没有",
    exOnlyRuns: "只看能不能跑完，不看结果",
    exOnlyAnswers: "只看有没有正常回应，不看内容",
    exHas: "要有",
    exHasNot: "不能有",
    exErrorHas: "错误提示里要有",
    exExitCode: "退出码 {n}",
    exStatusCode: "状态码 {n}",
    exActual: "实际看到",
    exAsExpected: "（和应该的一样）",
    exLastSeen: "上次看到",
    exBefore: "修之前",
    exNow: "现在",
    exMore: "更多",
    exPrepare: "先做的准备",
    exInput: "输给它的内容",
    exHeaders: "请求头",
    exBody: "请求内容",
    exRulesLabel: "关联的规矩：",
    exLastRun: "上次跑：{time}",
    exBlocked: "最近一次没跑成：{why}",
    exAdviceFix: "要改的是代码，例子不用动。",
    exAdviceRule: "关联的规矩改过（{rules}），例子可能旧了。",
    exAdviceSentBack: "你后来打回过，例子写的可能还是旧要求。等 AI 提新写法，或者你自己改。",
    exAdviceAsked: "你后来说过“{said}”，例子写的可能还是旧要求。等 AI 提新写法，或者你自己改。",
    exAdviceUnconfirmed: "你还没确认过，也可能是例子错了。",
    exYouSaid: "你说过：",
    exOldWording: "现在的写法",
    exNewWording: "新写法",
    exUseNewBtn: "用新的",
    exKeepOldBtn: "还按旧的",
    exConfirmBtn: "确认",
    exConfirmNote: "确认后，代码一变就会自动跑这条命令。",
    exOnGuardNote: "它已经在看着。确认后，坏了会亮红灯。",
    exManualOnly: "只在我点的时候跑",
    exWhyService: "接口类要先确认，才会自动跑。",
    exWhyManual: "你选了只在你点的时候跑。",
    exWhyTouches: "不会自动跑：每次跑都会改 {files}。",
    exWhyWrites: "不会自动跑：会改动项目文件 {files}。",
    exWhyNotRepeatable: "不会自动跑：不能重复跑。",
    exWhyNeverAsked: "这台电脑上还没跑过，点一次以后才会自动跑。",
    exWhyNoGit: "没有 git，看不出代码之后改没改，也不会自动跑。",
    exErrors: "错误输出",
    exOldBuild: "没有先编译这一步，跑的可能是 {folder}/ 里旧的那份。",
    exEditBtn: "改",
    exDropBtn: "去掉",
    exDropConfirm: "再点一次去掉",
    exRunBtn: "跑一次",
    exRunning: "在跑...",
    exNewTitle: "新的例子",
    exKindCommand: "命令",
    exKindHttp: "接口",
    exFieldTitle: "它看着什么，一句话说清",
    exFieldRun: "怎么跑（命令）",
    exFieldRequest: "请求，比如 GET /api/orders",
    exFieldServe: "启动服务的命令",
    exFieldEquals: "应该看到的全部内容，一字不差",
    exFieldSilent: "应该什么都没有",
    exFieldContains: "或者，只要包含这些（一行一个）",
    exMoreOptions: "更多选项",
    exFieldPrepare: "先做的准备，比如编译",
    exFieldHeaders: "请求头（一行一个，写成 名字: 值）",
    exFieldExcludes: "不能出现的内容（一行一个）",
    exFieldJson: "应该得到的 JSON（没写到的字段不管）",
    exFieldStderr: "错误提示里要有的内容（一行一个）",
    exFieldExitCode: "退出码（不填就是 0）",
    exFieldStatus: "状态码（不填就是 200）",
    exFieldPort: "固定端口（服务不认 PORT 时才填）",
    exFieldTimeout: "最多等几秒（不填就是 60）",
    exSaveNote: "保存就算你确认了。",
    exErrShape: "没有保存：有一项没写，或者写法不对。",
    exErrRequestPath: "地址只写服务自己的路径，以 / 开头，比如 /api/orders。",
    exErrSaysNothing: "要写清楚应该看到什么，不然什么都能通过。",
    exErrSecret: "里面有密码或密钥，没有保存。改写成 $API_KEY 这样的名字，跑的时候会自动填上。",
    exErrStale: "你看过之后它又改过了。看一眼现在的内容，再点一次。",
    exErrUnchanged: "已经是这样了。",
    exErrJson: "JSON 写得不对。",
    exNoneYet: "还没有例子看着它",
    exAskAiBtn: "让 AI 补一条",
    exAskAiText: "给这个里程碑补一条例子：用我真正会用的命令或接口，写全应该看到的内容，再跑一次。",
    exTouchingTitle: "这些例子也管到它的文件",
    exAcceptWith: "没问题（含 {n} 条例子）",
    exAcceptNote: "打勾的例子会一起确认，之后代码一变就自动重跑。",
    exAcceptChanged: "没保存：下面的例子在你看过之后变了。看一眼现在的内容，再点一次保存。",
    exAcceptRefused: "没保存，因为例子没确认成：",
    exGone: "（已经撤回）",
    oldRecordsTitle: "旧记录",
    oldTryIt: "试用的命令",
    rulesExamples: "有 {n} 条例子",
    rulesNoExamples: "还没有例子",
    deliveryRunExamplesBtn: "跑一遍这些例子",
    exNoOutput: "（什么都没有）",
    homeJustNow: "刚刚",
    homeFailsNow: "现在没过",
    homeDoubtful: "没过，轮到 AI 看",
    homeNewWording: "有新写法，选一个",
    homeLostRework: "打回过，但已经不在计划里了",
    homeLostReject: "驳回过，但已经不在计划里了",
    homeTask: "AI 没做成",
    homeTaskFeedback: "把你的反馈交给 AI",
    homeDiffers: "{title}：{why}",
    homeOwnCheck: "它自己的检查没过：{cmd}",
    homeMoreWrong: "（还有 {n} 处）",
    homeTogether: "{name} 等 {n} 个",
    homeOthers: "还有：{names}",
    homeExampleFails: "有例子没过：{title}：{why}",
    homeMaybeOld: "写的可能是旧要求",
    homeNotByItself: "它不会自己跑，点一次才知道好了没有。",
    homeFromTo: "要看到的从“{from}”改成“{to}”。",
    homeQuestions: "有 {n} 个问题",
    homeYouAsked: "你上次说：{note}",
    homeDone: "做好了（{n}{notes}）",
    homeSelfOnly: "，其中 {n} 个只有自测看着",
    homeUnchecked: "，{n} 个没有检查",
    homeRules: "规矩 {n}",
    homeDeadEnds: "死胡同 {n}",
    homeExamples: "例子 {n}",
    rulesOneAtATime: "先写完正在改的那一条",
    rulesMaybeBroken: "可能有 {n} 处没照做",
    homeAndMore: "{first} 等 {n} 处",
    homeShowRest: "还有 {n} 条",
    homeUnconfirmed: "还没确认",
    homeFilesLabel: "相关文件：",
    hookCopied: "已复制",
    hookCursorNote: "Cursor 自己收不到规矩和进度。把下面两行放进它的规则里，比如 AGENTS.md：",
    hookCursorLines:
      "开工前先运行 `{command} resume`，照着里面的规矩和进度做。\n收尾前运行 `{command} verify`，没过的先修好。",
    homeNow: "要你处理",
    homeLater: "有空再看",
    homeModules: "模块",
    homeOpenGroup: "进行中",
    homeWaitingGroup: "还没做",
    homeUnfinishedGroup: "还没做完",
    homeOtherGroup: "其他部分",
    homeWholeProject: "整个项目",
    homeCodeUnreadable: "git 读不出代码，看不出改没改，也不会自动重跑：{reason}",
    homeFilesUnreadable: "git 读不了这些，里面改了也看不出来：{files}",
    homeRulesTitle: "当前规矩",
    homeRulesFailed: "规矩没读出来：{why}",
    homeContextBtn: "上下文：开发日志和发给 AI 的内容",
    homeClosePanel: "关闭",
    homeDetailsBtn: "看详情",
    homeCompareBtn: "看两版",
    homeDecideBtn: "去拍板",
    homeLookAgainBtn: "复看",
    homeSendBackBtn: "打回重做",
    homeRecommended: "（推荐）",
    homeSeenAllBtn: "全部知道了",
    homeNoticedTitle: "失败后撤掉的做法，算死胡同吗",
    homeGuardsTitle: "AI 存的例子，已经在看着",
    homeGuardsNote: "不确认也会自动跑。确认过的，坏了会亮红灯。",
    homeChecked: "{ago}查过",
    homeCheckedBefore: "{ago}查过，之后代码又改了",
    homeStandingAgo: "{ago}：{text}",
    homeEmpty:
      "这里还没有内容。照常在终端里让 AI 干活就行：你提的长期要求、走不通的做法、修过的 bug，都会出现在这里；做好的东西坏了，这里会亮红。",
    homeHooks: "要让 AI 工具自动记下这些、每次开工都带上，在项目文件夹里运行一次：",
    homeFirstRule: "记一条规矩",
    homeManyFailing: "{n} 个做好的东西现在没过",
    homeManyBroken: "{n} 条确认过的例子现在没过",
    homeManyWordings: "{n} 条例子有新写法，等你选",
    homeManyTasks: "{n} 件派出去的事 AI 没做成",
    homeManyDecisions: "{n} 件事等你拍板",
    homeManyConflicts: "{n} 条规矩两版对不上",
    homeManyLost: "{n} 件打回过的事不在计划里了",
    homeManyReviews: "{n} 个要你看一眼",
    rerunBtn: "全部重跑一遍",
    rerunAsk: "会跑 {n} 项检查，要等一会儿。",
    rerunLeftOut: "另外 {n} 条只在单独点的时候跑。",
    rerunStart: "开始",
    rerunRunning: "跑完 {done}/{all}",
    rerunPassed: "{all} 项检查都过了",
    rerunFailed: "{all} 项检查里有 {n} 项没过",
    areaMenuLabel: "“{name}”的更多操作",
    areaRename: "改名",
    areaMerge: "和另一块合并",
    areaMergeWith: "和哪一块合并",
    areaReset: "恢复原样",
    areaNameLabel: "名字",
    areaChanged: "{n} 个文件改过",
    baseTitle: "存量",
    baseNote: "现在就能用的",
    baseFacts: "文件和命令",
    baseLoadFailed: "没读出来：{why}",
    baseChanged: "从起点到现在，改过 {n} 个文件。",
    baseSeenBtn: "这些改动我看过了",
    baseCommands: "现成的命令",
    baseChangesFiles: "会改文件，不能当检查",
    baseIsCheck: "已经是项目检查",
    baseMakeCheck: "设为项目检查",
    baseCheckTitle: "{command} 能跑完",
    baseCheckSet: "设好了，现在先跑一次。",
    basePackages: "{n} 个子包",
    baseHotFiles: "近 90 天改得最多",
    baseTimes: "{n} 次",
    baseRuleFiles: "规则文件：保留原样，由各工具照读",
    baseNewFolders: "新出现的目录：",
    baseUncovered: "共 {all} 个文件，{n} 个不在任何卡片上。哪里记下规矩或例子，哪里就会长出卡片。",
    basePlan: "Markdown 计划",
    basePlanNote: "{path}（{n} 个任务）没有自动采用。要接着做它，在终端运行：",
    planOfferBtn: "让 AI 画出已有功能",
    planOfferNote:
      "AI 会读代码、提交记录和文档，画出哪些现在就能用、哪些没做完、卡在哪、谁依赖谁。它只看，不改。",
    planAgainBtn: "重新画一遍",
    planOfferBusy: "AI 正在读代码，画好会自己出现...",
    planLooking: "正在找可用的 AI...",
    workTitle: "正在做",
    workWaitingTitle: "已提交，等合进来",
    workNote: "合进来后会自动重查",
    workRunning: "正在做",
    workWaiting: "已提交，等合进来",
    workBelongs: "属于 {name}",
    workAlso: "也动到 {names}",
    workNowhere: "没动到图上哪一块",
    workAlsoChip: "连带改到 · {ago}",
    workMore: "还有 {n} 件",
    workHomeless: "另外在做，没动到图上哪一块：{names}",
    crewAsked: "你说的：{text}",
    crewDone: "做完了",
    crewFailed: "没做成",
    crewStopped: "中途停了，没有交代结果",
    crewWaiting: "还没派出去",
    gapFiles: "图上还没有的新代码：{names}",
    gapGone: "代码已经不在原来的地方：{names}",
    gapChanged: "改了很多，说明可能过时：{names}",
    gapWentOn: "当时没做完，之后有人接着做了：{names}",
    gapBtn: "让 AI 更新这张图",
    viewTabHome: "现状",
    cmdPaletteActionHome: "去“现状”",
    homeSavedWaiting: "已保存。有终端在等你，点右上角的按钮就会发过去。",
    homeAllSelfOnly: "，都只有自测看着",
    homeWhich: "“{a}”，还是“{b}”？",
    homeRanPassed: "又跑了一次，现在通过了",
    homeRanFailed: "又跑了一次，还是没过",
    homeRulesHere: "专管这里的规矩",
    planFile: "计划文件",
    errFileLine: "{file} 读不出来：第 {line} 行附近多了或少了逗号、引号或括号。",
    errFileContent: "{file} 读不出来，里面有一处写法不对（{detail}）。",
    errBadFolderName: "“{detail}”不能当文件夹名：只能用中文、字母、数字、点、- 和 _，不能有空格。",
    errFolderExists: "这个文件夹已经有了：{detail}。换个名字，或者从“已有的项目”添加它。",
    errFolderMissing: "没有这个文件夹：{detail}",
    errServiceNotStarted: "这个文件夹里的 PlanLens 没启动起来：{detail}",
    errNoAnswer: "{detail} 现在没有回答，可能正忙。过一会儿再试。",
    errProjectNotRunning: "这个项目的 PlanLens 已经关了，要看它就重新添加。",
    errOrcaFailed: "Orca 没有完成：{detail}",
    errNothingToSeal: "没有可以封存的：没有新做完的里程碑。",
    errPlanInWork: "已经有 AI 在画了：{detail}。等它画完再说。",
    errCommitFailed: "没有提交成。git 说：{detail}",
    errNothingToCommit: "没有可以提交的：文件都没有改动。",
    errRunnerUnavailable: "{detail} 现在用不了，可能没有安装。",
    errBadModel: "“{detail}”不是能用的模型名。",
    errCheckTooSlow: "跑了 {detail} 分钟还没有结果，已经停掉。",
    errStateFailed: "读不出它的状态（{detail}）。",
    offline: "连不上本机的 PlanLens。",
    ownService: "本机的 PlanLens",
    errOtherProject: "这个地址现在是另一个项目“{detail}”了。",
    staleShown: "下面是之前的样子（{ago}）。",
    staleStart: "在项目文件夹里运行 planlens，页面会自己接上。",
    staleRepair: "让 AI 修好它，页面会自己更新。",
    staleWait: "恢复以后，页面会自己更新。",
    staleOther: "下面还是原来的项目（{ago}的样子），在这里改不了了。没存的字先复制出来，再",
    staleOpenOther: "打开“{name}”",
    checkNotRun: "检查没跑成：",
    loadBack: "回到原来的项目",
    fleetNoAnswer: "没有回答",
    fleetUnreadable: "读不出来",
    fleetNoAnswerWhy: "它的 PlanLens 现在没有回答，可能正忙。有没有事等你，暂时不知道。",
    fleetUnknown: "有 {n} 个没问到",
    fleetQueueUnknown: "{names} 现在问不到，那边有没有事等你还不知道。",
    runnerFromRepo: "来自这个仓库",
    runnerRuns: "实际运行的是：",
    runnerLeftOut: "这个仓库自带、但和已有的同名，没有采用：{names}",
    checkingNow: "正在自动检查：{name}",
    nothingToSave: "没有要保存的。",
  },
};

export function getHumanStateLabel(state: HumanNodeState, locale: Locale): string {
  const t = MESSAGES[locale];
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
    case "checked":
      return t.humanChecked;
    case "human_accepted":
      return t.humanAccepted;
    case "existing":
      return t.humanExisting;
    case "unfinished":
      return t.humanUnfinished;
    case "waiting":
      return t.humanWaiting;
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
  blueprintTexts: {
    "Checkout Payment Retry": "结账支付失败重试",
    "Recover gracefully from transient payment gateway timeouts without double-charging customers.":
      "支付网关偶尔超时的时候能自己恢复，也不会重复扣顾客的钱。",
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
  /** Titles, explanations and quotes of the examples. */
  examples: {
    "A busy gateway is tried again after a short wait": "网关忙的时候，稍等一下再试",
    "The same order is never charged twice": "同一个订单不会扣两次钱",
    'Line 1 should be "charged once" but is "charged twice".':
      '第 1 行应该是 "charged once"，实际是 "charged twice"。',
    "A declined card is not tried again": "被拒的卡不再重试",
    'Line 1 should be "give up" but is "retry after 200 ms".':
      '第 1 行应该是 "give up"，实际是 "retry after 200 ms"。',
    "A charge can be looked up": "能查到一笔扣款",
  } as Record<string, string>,
};

/** The title or the goal of the demo plan. */
export function getDemoBlueprintText(text: string, isDemo: boolean, locale: Locale): string {
  if (!isDemo || locale !== "zh") return text;
  return DEMO_ZH_OVERLAY.blueprintTexts[text] ?? text;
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

/** The demo in the list of all projects. */
export function getDemoProject(project: FleetServerStatus, locale: Locale): FleetServerStatus {
  if (project.workspaceId !== "demo" || locale !== "zh") return project;
  const titleOf = ({ nodeId, title }: FleetAttentionItem) =>
    nodeId
      ? getDemoNodeTitle(nodeId, title, true, locale)
      : (DEMO_ZH_OVERLAY.examples[title] ?? title);
  return {
    ...project,
    name: "演示",
    blueprintTitle: getDemoBlueprintText(project.blueprintTitle, true, locale),
    attentionItems: project.attentionItems.map((item) => ({ ...item, title: titleOf(item) })),
  };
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

/** The milestones with every text as the page shows it. */
export function getDemoNodes(
  nodes: ReconciledNode[],
  isDemo: boolean,
  locale: Locale,
): ReconciledNode[] {
  if (!isDemo || locale !== "zh") return nodes;
  return nodes.map((node) => ({
    ...node,
    title: getDemoNodeTitle(node.id, node.title, isDemo, locale),
    summary: getDemoNodeSummary(node.id, node.summary, isDemo, locale),
    assumptionStates: node.assumptionStates.map((asked) => ({
      ...asked,
      statement: getDemoAssumptionStatement(asked.id, asked.statement, isDemo, locale),
    })),
  }));
}

const getDemoExampleText = (text: string): string => DEMO_ZH_OVERLAY.examples[text] ?? text;

function getDemoExample<T extends ExampleVersionView>(example: T): T {
  const explain = <S extends { explanation?: string }>(seen: S): S =>
    seen.explanation ? { ...seen, explanation: getDemoExampleText(seen.explanation) } : seen;
  const { title, result, caught, blocked } = example;
  return {
    ...example,
    title: getDemoExampleText(title),
    ...(result ? { result: explain(result) } : {}),
    ...(caught ? { caught: explain(caught) } : {}),
    ...(blocked ? { blocked: explain(blocked) } : {}),
  };
}

export function getDemoExamples(
  examples: ExampleView[],
  isDemo: boolean,
  locale: Locale,
): ExampleView[] {
  if (!isDemo || locale !== "zh") return examples;
  return examples.map((example) => {
    const { proposal } = example;
    if (!proposal) return getDemoExample(example);
    const { quote } = proposal;
    const said = quote ? { quote: getDemoExampleText(quote) } : {};
    return {
      ...getDemoExample(example),
      proposal: { ...getDemoExample(proposal), ...said },
    };
  });
}

export function getDemoGeneralNotes(notes: string, isDemo: boolean, locale: Locale): string {
  if (!isDemo || locale !== "zh") return notes;
  if (notes === DEMO_DEFAULT_GENERAL_NOTES_EN) {
    return DEMO_ZH_OVERLAY.generalNotes;
  }
  return notes;
}
