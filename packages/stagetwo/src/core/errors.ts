// Every failure has a stable error code and exit code: the CLI contract that CI scripts and,
// later, the desktop app and the VS Code extension rely on. Exit 2 is reserved for usage mistakes.

export type ErrorCode =
  /** a file or folder could not be read */
  | 'STAGETWO_IO'
  /** stagetwo.toml or todo.toml is wrong, or a change to the project does not fit it */
  | 'STAGETWO_CONFIG'
  /** a Jenkins or TeamCity server could not be reached, refused, or answered something unexpected */
  | 'STAGETWO_SERVER'
  /** convert would overwrite files that are there; --force allows it */
  | 'STAGETWO_EXISTS'
  /** a bug: anything not foreseen */
  | 'STAGETWO_INTERNAL'

/** What the CLI prints for a failure: `{"ok": false, "error": <ErrorReport>}` */
export type ErrorReport = {
  code: ErrorCode
  exit_code: number
  message: string
}

export class StageTwoError extends Error {
  readonly code: ErrorCode
  readonly exitCode: number

  constructor(code: ErrorCode, exitCode: number, message: string) {
    super(message)
    this.code = code
    this.exitCode = exitCode
  }

  report(): ErrorReport {
    return { code: this.code, exit_code: this.exitCode, message: this.message }
  }
}

export const ioError = (message: string) => new StageTwoError('STAGETWO_IO', 10, message)

/** Anything thrown, as a StageTwoError: unknown failures keep their message and exit 1. */
export function asStageTwoError(e: unknown): StageTwoError {
  if (e instanceof StageTwoError) return e
  const err = e as NodeJS.ErrnoException
  if (err?.code === 'ENOENT' || err?.code === 'EACCES' || err?.code === 'ENOTDIR') return ioError(err.message)
  return new StageTwoError('STAGETWO_INTERNAL', 1, err?.message ?? String(e))
}
