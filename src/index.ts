// Public library surface.
export { compileSession, CONTINUE_PROMPT, continuePromptFor, type CompileRequest, type CompileResult, type CompileTarget } from "./session.ts";
export { compileCheckpoint } from "./compile.ts";
export { DEFAULT_MODEL, DEFAULT_PROVIDER, DEFAULT_THINKING } from "./defaults.ts";
export {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  filePath,
  HEADER_LINES,
  normalizeFileSpec,
  selectFiles,
  validateCheckpoint,
  type CheckpointPrimer,
  type ContinuationState,
  type CuratedCheckpoint,
  type FileSlice,
  type FileSpec,
  type PromptStyle,
  type RepoInfo,
  type RepoMap,
  type SelectFilesResult,
  type ThinkingLevel,
  type VerificationItem,
} from "./manifest.ts";
export {
  compileSteps,
  gitState,
  renderClosingAnchor,
  renderExecuteContract,
  renderProse,
  renderRecallPacket,
  renderTurn1,
  turn1For,
  type Call,
  type CompileStepsOptions,
  type GitState,
  type PreludeMode,
  type RecallPacket,
  type Step,
  type TurnPlan,
} from "./ir.ts";
export {
  defaultCallId,
  executeSteps,
  piRunner,
  type ExecutedCall,
  type ExecutedTurn,
  type ToolOutcome,
  type WorkspaceRunner,
} from "./executor.ts";
export {
  apiFor,
  DIALECTS,
  resolveDialect,
  type CanonicalMessage,
  type DialectContext,
  type DialectKind,
  type ThinkingPolicy,
} from "./dialects/index.ts";
export {
  EMITTERS,
  resolveEmitter,
  toChatMessages,
  writeForkedSession,
  type EmitContext,
  type EmitResult,
  type Harness,
  type SessionEmitter,
} from "./emitters/index.ts";
export {
  approxTokens,
  dropPairs,
  errorRetryIds,
  loadPiMessages,
  pairs,
  refreshReads,
  supersededIds,
  uncitedIds,
  type Msg,
  type Pair,
} from "./prune.ts";
export { createRetconServer } from "./serve.ts";
export { runHook, type PluginContext, type RetconPlugin } from "./plugins.ts";
export {
  editedPaths,
  hasOrphanedToolResult,
  lastThought,
  pairIntegrity,
  prepareTail,
  rebaseMessages,
  refreshTailReads,
  rounds,
  tailRounds,
  type PairIntegrity,
  type PrepareTailOptions,
  type TailReport,
} from "./splice.ts";
