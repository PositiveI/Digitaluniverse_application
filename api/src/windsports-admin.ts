// GET /api/admin/windsports (Story 6.3; AD-43 to AD-45; E06-REQ-34 to E06-REQ-42): the report of the
// admin page /admin/windsports/. API Gateway checks the Cognito JWT before the Lambda runs (AD-8); this
// core trusts the route. Core without AWS: the DynamoDB client, table, clock and log are injected, so
// tests call it directly; windsports-admin-lambda.ts wires it to DynamoDB and API Gateway.
//
// Scans every page of windsports-events with a projection on the nine attributes of the report and
// counts with the shared rules (shared/src/windsports-report.ts, WindsportsCounter). The answer holds
// numbers, keys and rounded points only, never an id or watch_id (E06-REQ-41). A failed page ends the
// call without a partial result; logs and answers name only the error name of the SDK, never its message,
// a coordinate, an id or a watch_id (E06-REQ-42).
//
// The Scan loop repeats the pattern of stats/src/table.ts instead of sharing it: that one carries the job's
// error codes, and a shared scan block would change 6.2 code. The counting rules are shared.
import { ScanCommand, type AttributeValue, type ScanCommandInput } from '@aws-sdk/client-dynamodb';
import { WINDSPORTS_REPORT_FIELDS, WindsportsReportBuilder, type WindsportsReport, type WindsportsReportRow } from '../../shared/src/windsports-report.ts';
import { respond, type HttpResponse } from './orders.ts';

/** The only route of this Lambda. */
export const WINDSPORTS_ROUTE_KEY = 'GET /api/admin/windsports';

/** The part of the DynamoDB client the handler uses; tests pass a fake. */
export interface DynamoLike {
  send(command: ScanCommand): Promise<unknown>;
}

/** Log entry: a message and at most an error name; never a value of the table. */
export interface WindsportsLogEntry {
  readonly msg: string;
  readonly code?: string;
}

export interface WindsportsHandlerDeps {
  readonly dynamo: DynamoLike;
  readonly table: string;
  readonly now: () => Date;
  readonly log?: (entry: WindsportsLogEntry) => void;
}

export interface WindsportsRequest {
  readonly routeKey: string;
}

export type WindsportsErrorCode = 'not_found' | 'raw_table_missing' | 'internal';

const MESSAGES: Record<WindsportsErrorCode, string> = {
  not_found: 'No such route.',
  raw_table_missing: 'The table of the Windsports raw data does not exist yet.',
  internal: 'Internal error, try again.',
};

/** Projection on exactly the nine attributes of the report, by placeholder names. */
export const REPORT_PROJECTION = WINDSPORTS_REPORT_FIELDS.map((field) => `#${field}`).join(', ');
export const REPORT_ATTRIBUTE_NAMES: Record<string, string> = Object.fromEntries(WINDSPORTS_REPORT_FIELDS.map((field) => [`#${field}`, field]));

/** Name of an AWS SDK error, reduced to safe characters; never its message. */
export function errorName(err: unknown): string {
  const name = typeof err === 'object' && err !== null ? (err as { name?: unknown }).name : undefined;
  return typeof name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(name) ? name : 'Error';
}

/** Text of a stored attribute: the table holds strings; a number is read as its text. */
function text(value: AttributeValue | undefined): string {
  if (value && typeof value.S === 'string') return value.S;
  if (value && typeof value.N === 'string') return value.N;
  return '';
}

function errorResponse(status: number, code: WindsportsErrorCode): HttpResponse {
  return respond(status, { error: { code, message: MESSAGES[code] } });
}

type ScanPage = { Items?: Array<Record<string, AttributeValue>>; LastEvaluatedKey?: Record<string, AttributeValue> };

/** Counts all pages of a Scan of `table` (throws the SDK error of a failed page; nothing partial). */
export async function buildReport(dynamo: DynamoLike, table: string, now: Date): Promise<WindsportsReport> {
  const builder = new WindsportsReportBuilder(now);
  let startKey: Record<string, AttributeValue> | undefined;
  do {
    const input: ScanCommandInput = {
      TableName: table,
      ProjectionExpression: REPORT_PROJECTION,
      ExpressionAttributeNames: REPORT_ATTRIBUTE_NAMES,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    };
    const page = (await dynamo.send(new ScanCommand(input))) as ScanPage;
    for (const item of page.Items ?? []) {
      builder.add(Object.fromEntries(WINDSPORTS_REPORT_FIELDS.map((field) => [field, text(item[field])])) as WindsportsReportRow);
    }
    startKey = page.LastEvaluatedKey && Object.keys(page.LastEvaluatedKey).length > 0 ? page.LastEvaluatedKey : undefined;
  } while (startKey);
  return builder.result();
}

export function createWindsportsHandler(deps: WindsportsHandlerDeps): (request: WindsportsRequest) => Promise<HttpResponse> {
  const log = deps.log ?? ((entry: WindsportsLogEntry) => console.log(JSON.stringify(entry)));
  return async function handle(request: WindsportsRequest): Promise<HttpResponse> {
    if (request.routeKey !== WINDSPORTS_ROUTE_KEY) return errorResponse(404, 'not_found');
    try {
      return respond(200, await buildReport(deps.dynamo, deps.table, deps.now()));
    } catch (err) {
      const code = errorName(err);
      // Before Story 6.1 is rolled out the table does not exist: a clear hint on the page, no alarm.
      if (code === 'ResourceNotFoundException') {
        log({ msg: 'windsports raw table missing', code });
        return errorResponse(503, 'raw_table_missing');
      }
      log({ msg: 'windsports report failed', code });
      return errorResponse(500, 'internal');
    }
  };
}
