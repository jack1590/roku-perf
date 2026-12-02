export type PerfErrorCode =
  | 'bad_option'
  | 'bad_path'
  | 'connect'
  | 'write'
  | 'aborted'
  | 'stream_http'
  | 'rrm_not_found'
  | 'rrm_exit'
  | 'rrm_no_output'
  | 'rrm_bad_output';

/** Every failure in roku-perf. `code` is stable; `message` is for humans. */
export class PerfError extends Error {
  readonly code: PerfErrorCode;
  /** The Resource Monitor process exit code, for `rrm_exit`. */
  readonly exitCode?: number;

  constructor(code: PerfErrorCode, message: string, extra: { exitCode?: number; cause?: unknown } = {}) {
    super(message, extra.cause === undefined ? undefined : { cause: extra.cause });
    this.name = 'PerfError';
    this.code = code;
    if (extra.exitCode !== undefined) this.exitCode = extra.exitCode;
  }
}
