export type RetconErrorCode =
  | "INVALID_INPUT"
  | "INVALID_CONFIG"
  | "INVALID_CHECKPOINT"
  | "INVALID_SLICE_SET"
  | "INVALID_CONTEXT"
  | "INVALID_DIALECT"
  | "INVALID_HARNESS"
  | "DIALECT_INCOMPATIBLE"
  | "PATH_ESCAPE"
  | "INTEGRITY_ERROR"
  | "EXECUTION_FAILED"
  | "TIMEOUT"
  | "ABORTED"
  | "PAYLOAD_TOO_LARGE"
  | "UNAUTHORIZED";

const ERROR_META: Record<RetconErrorCode, { exitCode: 1 | 2; httpStatus: number }> = {
  INVALID_INPUT: { exitCode: 2, httpStatus: 400 },
  INVALID_CONFIG: { exitCode: 2, httpStatus: 400 },
  INVALID_CHECKPOINT: { exitCode: 2, httpStatus: 400 },
  INVALID_SLICE_SET: { exitCode: 2, httpStatus: 400 },
  INVALID_CONTEXT: { exitCode: 2, httpStatus: 400 },
  INVALID_DIALECT: { exitCode: 2, httpStatus: 400 },
  INVALID_HARNESS: { exitCode: 2, httpStatus: 400 },
  DIALECT_INCOMPATIBLE: { exitCode: 2, httpStatus: 400 },
  PATH_ESCAPE: { exitCode: 2, httpStatus: 400 },
  PAYLOAD_TOO_LARGE: { exitCode: 2, httpStatus: 413 },
  UNAUTHORIZED: { exitCode: 2, httpStatus: 401 },
  INTEGRITY_ERROR: { exitCode: 1, httpStatus: 422 },
  EXECUTION_FAILED: { exitCode: 1, httpStatus: 500 },
  TIMEOUT: { exitCode: 1, httpStatus: 504 },
  ABORTED: { exitCode: 1, httpStatus: 499 },
};

export class RetconError extends Error {
  readonly code: RetconErrorCode;
  readonly exitCode: 1 | 2;
  readonly httpStatus: number;

  constructor(code: RetconErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "RetconError";
    this.code = code;
    this.exitCode = ERROR_META[code].exitCode;
    this.httpStatus = ERROR_META[code].httpStatus;
  }
}

export function isRetconError(error: unknown): error is RetconError {
  return error instanceof RetconError;
}
