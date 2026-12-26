// Request handling of windsports-ingest (E06, Story 6.1): parse the body of POST /statistic, build the
// item of windsports-events and the exact responses of the old Lambda windsports-data (E06-REQ-05:
// same status codes, bodies and headers, byte for byte). Nothing here logs; callers log only error names.
import {
  fieldText,
  WINDSPORTS_EVENT_FIELDS,
  type WindsportsEvent,
} from '../../shared/src/windsports-events.ts';

/** Lambda proxy response as API Gateway expects it. */
export interface ProxyResponse {
  readonly statusCode: number;
  readonly headers?: Record<string, string>;
  readonly body: string;
}

/** The part of the API Gateway proxy event the Lambda reads. */
export interface ProxyEvent {
  readonly body?: string | null;
}

// Responses of windsports-data (index.mjs, read 2026-12-26). Do not change: the Garmin app relies on them.
export const RESPONSE_OK: ProxyResponse = {
  statusCode: 200,
  body: '{"message":"Statistical data successfully recorded."}',
};
export const RESPONSE_INVALID_JSON: ProxyResponse = {
  statusCode: 400,
  headers: { 'Content-Type': 'application/json' },
  body: '{"error":"Invalid JSON in request body"}',
};
export const RESPONSE_BODY_REQUIRED: ProxyResponse = {
  statusCode: 400,
  headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  body: JSON.stringify({ error: 'Request body is required', message: 'Please provide a valid JSON body in your POST request' }),
};
export const RESPONSE_FAILED: ProxyResponse = {
  statusCode: 500,
  body: '{"error":"Statistical data report not successfull!"}',
};

/** Prefix of the id given to a call without id (Decision 2026-12-26): noid-<awsRequestId>. */
export const NO_ID_PREFIX = 'noid-';

export type ParsedBody = { readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly response: ProxyResponse };

/**
 * Body as windsports-data reads it: `event.body ? JSON.parse(event.body) : null`; invalid JSON → 400
 * «Invalid JSON»; a falsy result (no body, "", null, false, 0) → 400 «Request body is required».
 */
export function parseBody(event: ProxyEvent | null | undefined): ParsedBody {
  let body: unknown;
  try {
    body = event?.body ? JSON.parse(event.body) : null;
  } catch {
    return { ok: false, response: RESPONSE_INVALID_JSON };
  }
  if (!body) return { ok: false, response: RESPONSE_BODY_REQUIRED };
  return { ok: true, body };
}

/**
 * Item of windsports-events from a parsed body (E06-REQ-02): the ten payload fields under their names,
 * each as text (missing or null → ""); further payload fields are ignored, as before. A missing or blank
 * id becomes noid-<awsRequestId>, so the call is kept and table and CSV count the same.
 */
export function toEvent(body: unknown, awsRequestId: string): WindsportsEvent {
  const source = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const event = Object.fromEntries(WINDSPORTS_EVENT_FIELDS.map((field) => [field, fieldText(source[field])])) as WindsportsEvent;
  // The trimmed id is the key, like the import and the usage-figures job count sessions.
  event.id = event.id.trim() || `${NO_ID_PREFIX}${awsRequestId}`;
  return event;
}

/** Name of an AWS SDK or Node error (e.g. ConditionalCheckFailedException), reduced to safe characters. */
export function errorName(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(name) ? name : 'Error';
}

/** Number of attempts the AWS SDK made before it threw this error (set by its retry middleware), if known. */
export function sdkAttempts(err: unknown): number | undefined {
  const meta = typeof err === 'object' && err !== null ? (err as { $metadata?: { attempts?: unknown } }).$metadata : undefined;
  return typeof meta?.attempts === 'number' ? meta.attempts : undefined;
}

/** HTTP status of an AWS SDK error, if any. */
export function httpStatus(err: unknown): number | undefined {
  const meta = typeof err === 'object' && err !== null ? (err as { $metadata?: { httpStatusCode?: unknown } }).$metadata : undefined;
  return typeof meta?.httpStatusCode === 'number' ? meta.httpStatusCode : undefined;
}
