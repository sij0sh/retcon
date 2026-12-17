// Public library surface. Internals (planner/renderer helpers, call ids, emitter registry, historic
// rendering) stay module-private; import a source module directly only from this repo's tests.
export { compileSession, CONTINUE_PROMPT, continuePromptFor, type CompileRequest, type CompileResult, type CompileTarget } from "./session.ts";
export { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
export { isRetconError, RetconError, type RetconErrorCode } from "./errors.ts";
export { loadRetconConfig, type ApiSource, type ResolvedRetconConfig, type RetconConfig } from "./config.ts";
export {
  contextToCheckpoint,
  trimBaselineTail,
  type ContextAdapterOptions,
  type ContextFileItem,
  type ContextPacket,
  type ContextRange,
} from "./adapters/context.ts";
export { mergeContextPackets, type MergeContextOptions } from "./adapters/merge.ts";
export {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  isBinaryFile,
  MAX_BASELINE_RECORDED_BYTES,
  resolveContainedPath,
  selectFiles,
  validateCheckpoint,
  type BaselineRecorded,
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
export { gitState, type Call, type GitState, type LiveCall, type RecordedCall, type Step, type TurnPlan } from "./ir.ts";
export {
  executeSteps,
  gitSnapshotRunner,
  piRunner,
  type ExecuteStepsOptions,
  type ExecutedCall,
  type ExecutedTurn,
  type GitSnapshotOptions,
  type PiRunnerOptions,
} from "./executor.ts";
export { nodeRunner, type NodeRunnerOptions, type ToolOutcome, type WorkspaceRunner } from "./node-runner.ts";
export { apiFor, resolveDialect, type CanonicalMessage, type DialectKind } from "./dialects/index.ts";
export { writeForkedSession, type Harness, type LaunchSpec } from "./emitters/index.ts";
export { approxTokens, dropPairs, errorRetryIds, pairs, supersededIds, uncitedIds, type Msg, type Pair } from "./prune.ts";
export { loadPiContext, loadPiMessages } from "./pi-loader.ts";
export { inspectSession, type InspectReport, type SessionFormat } from "./inspect.ts";
export { createRetconServer, type RetconServerOptions } from "./serve.ts";
export type { PluginContext, RetconPlugin } from "./plugins.ts";
export {
  inferApiFor,
  pairIntegrity,
  prepareTail,
  refreshReads,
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
  historicPrompt,
  type HistoricCompileRequest,
  type HistoricCompileResult,
  type HistoricMode,
  type HistoricSetResult,
} from "./historic.ts";
export {
  validateHistoricSliceSet,
  type AsOfBasis,
  type HistoricPassage,
  type HistoricSlice,
  type HistoricSliceSet,
  type SliceEndKind,
} from "./historic-contract.ts";
