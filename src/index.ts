// Public library surface.
export { compileSession, CONTINUE_PROMPT, continuePromptFor, type CompileRequest, type CompileResult, type CompileTarget } from "./session.ts";
export { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
export { isRetconError, RetconError, type RetconErrorCode } from "./errors.ts";
export { configPath, loadRetconConfig, lookupPiModelApi, type ApiSource, type ResolvedRetconConfig, type RetconConfig } from "./config.ts";
export {
  contextToCheckpoint,
  type ContextAdapterOptions,
  type ContextFileItem,
  type ContextPacket,
  type ContextRange,
} from "./adapters/context.ts";
export {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  filePath,
  HEADER_LINES,
  isBinaryFile,
  normalizeFileSpec,
  resolveContainedPath,
  selectFiles,
  validateCheckpoint,
  type CheckpointPrimer,
  type CuratedCheckpoint,
  type FileSlice,
  type FileSpec,
  type RepoInfo,
  type RepoMap,
  type SelectFilesOptions,
  type SelectFilesResult,
  type ThinkingLevel,
} from "./manifest.ts";
export {
  compileSteps,
  findGoalOverlappingInvariants,
  gitState,
  renderClosingAnchor,
  renderTurn1,
  type Call,
  type CompileStepsOptions,
  type GitState,
  type LiveCall,
  type RecordedCall,
  type Step,
  type TurnPlan,
} from "./ir.ts";
export {
  DEFAULT_GIT_TIMEOUT_MS,
  defaultCallId,
  executeSteps,
  gitSnapshotRunner,
  historicText,
  piRunner,
  type ExecuteStepsOptions,
  type GitSnapshotOptions,
  type ExecutedCall,
  type ExecutedTurn,
  type PiRunnerOptions,
} from "./executor.ts";
export {
  DEFAULT_COMMAND_TIMEOUT_MS,
  formatReadWindow,
  nodeRunner,
  type NodeRunnerOptions,
  type ToolOutcome,
  type WorkspaceRunner,
} from "./node-runner.ts";
export {
  apiFor,
  DIALECTS,
  isPlaintextApi,
  isSignedApi,
  resolveDialect,
  type CanonicalMessage,
  type DialectContext,
  type DialectKind,
  type ThinkingPolicy,
} from "./dialects/index.ts";
export {
  EMITTERS,
  buildLaunchSpec,
  claudeProjectSlug,
  claudeStoreDir,
  piStoreDir,
  resolveEmitter,
  toChatMessages,
  toClaudeEntries,
  writeForkedSession,
  type EmitContext,
  type EmitResult,
  type Harness,
  type LaunchSpec,
  type SessionEmitter,
} from "./emitters/index.ts";
export {
  approxTokens,
  dropPairs,
  errorRetryIds,
  pairs,
  refreshReads,
  supersededIds,
  uncitedIds,
  type Msg,
  type Pair,
} from "./prune.ts";
export { loadPiContext, loadPiMessages, piAncestryComplete } from "./pi-loader.ts";
export { detectSessionFormat, inspectSession, type InspectReport, type SessionFormat } from "./inspect.ts";
export { createRetconServer, type RetconServerOptions } from "./serve.ts";
export { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
export {
  editedPaths,
  inferApiFor,
  lastThought,
  pairIntegrity,
  prepareTail,
  rebaseMessages,
  refreshTailReads,
  rounds,
  signatureIntegrity,
  tailRounds,
  type PairIntegrity,
  type PrepareTailOptions,
  type SignatureIssue,
  type TailPruneMode,
  type TailReport,
} from "./splice.ts";
export {
  compileHistoricSlice,
  compileHistoricSliceSet,
  historicClosing,
  historicPrompt,
  selectHistoricFiles,
  unsnapshotted,
  type HistoricCompileRequest,
  type HistoricCompileResult,
  type HistoricMode,
  type HistoricSetResult,
  type SelectHistoricFilesResult,
} from "./historic.ts";
export {
  validateHistoricSliceSet,
  type AsOfBasis,
  type HistoricPassage,
  type HistoricSlice,
  type HistoricSliceSet,
  type SliceEndKind,
} from "./historic-contract.ts";
