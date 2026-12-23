export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Error raised by a translation provider. `fatal` = retrying cannot help (auth, missing binary). */
export class ProviderError extends Error {
  constructor(
    message: string,
    public fatal = false,
  ) {
    super(message);
  }
}

export function isAbort(e: unknown): boolean {
  return e instanceof Error && (e.name === 'AbortError' || (e as { code?: string }).code === 'ABORT_ERR');
}
