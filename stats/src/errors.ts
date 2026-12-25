// AD-26: every failure of the job leaves as StatsJobError with a code and, for CSV problems, the
// line number. The message never carries values from the raw data, bucket names or the message
// of the original error (csv-parse quotes field values, the S3 client names buckets and keys).

export class StatsJobError extends Error {
  readonly code: string;
  declare readonly line?: number;

  constructor(code: string, line?: number) {
    super(line === undefined ? `stats job failed: ${code}` : `stats job failed: ${code} at line ${line}`);
    this.name = 'StatsJobError';
    this.code = code;
    if (line !== undefined) this.line = line;
  }
}

/** Name of an AWS SDK or Node error (e.g. NoSuchKey, AccessDenied), reduced to safe characters. */
export function errorName(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(name) ? name : 'Error';
}

/** HTTP status of an AWS SDK error, if any. */
export function httpStatus(err: unknown): number | undefined {
  const meta = typeof err === 'object' && err !== null ? (err as { $metadata?: { httpStatusCode?: unknown } }).$metadata : undefined;
  return typeof meta?.httpStatusCode === 'number' ? meta.httpStatusCode : undefined;
}
