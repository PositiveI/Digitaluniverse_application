// Counting of the Windsports raw data from the table windsports-events (E06, Story 6.2; AD-44,
// E06-REQ-24 to E06-REQ-26, E06-REQ-29 to E06-REQ-31). Scans every page of the table, asks only for the
// six attributes the counting needs and hands every item to the shared WindsportsCounter, the same
// rules as for daten.csv (shared/src/windsports-rules.ts). Item values stay in the counter's sets of
// this call (AD-26); errors carry only a code, never a value or the message of the SDK error.
import { ScanCommand, type AttributeValue, type ScanCommandInput } from '@aws-sdk/client-dynamodb';
import { WINDSPORTS_COUNTED_FIELDS, WindsportsCounter, type WindsportsRow } from '../../shared/src/windsports-rules.ts';
import { statsFromCounter, type AggregateOptions } from './aggregate.ts';
import type { WindsportsStats } from './contract.ts';
import { errorName, StatsJobError } from './errors.ts';

/** The part of the DynamoDB client the job uses; tests pass a fake. */
export interface DynamoLike {
  send(command: ScanCommand): Promise<unknown>;
}

/** E06-REQ-26: projection on exactly the six counted attributes, by placeholder names. */
export const SCAN_PROJECTION = WINDSPORTS_COUNTED_FIELDS.map((field) => `#${field}`).join(', ');
export const SCAN_ATTRIBUTE_NAMES: Record<string, string> = Object.fromEntries(WINDSPORTS_COUNTED_FIELDS.map((field) => [`#${field}`, field]));

/** Text of a stored attribute: windsports-ingest and the import store strings; a number is read as its text. */
function text(value: AttributeValue | undefined): string {
  if (value && typeof value.S === 'string') return value.S;
  if (value && typeof value.N === 'string') return value.N;
  return '';
}

/** Error code of a failed Scan: name only, never the SDK message (it may name the table or values). */
function scanError(err: unknown): StatsJobError {
  const name = errorName(err);
  if (name === 'ResourceNotFoundException') return new StatsJobError('RAW_TABLE_NOT_FOUND');
  if (name === 'AccessDeniedException' || name === 'AccessDenied') return new StatsJobError('RAW_ACCESS_DENIED');
  return new StatsJobError(`RAW_SCAN_${name}`);
}

/**
 * Counts watches, sessions and countries over all pages of a Scan of `table` (E06-REQ-25) and returns
 * the file content in contract order. Throws StatsJobError (RAW_TABLE_NOT_FOUND, RAW_ACCESS_DENIED,
 * RAW_SCAN_<name>, MISSING_FIELD_WATCH_ID) and nothing else; nothing is counted from a partial scan.
 */
export async function aggregateTable(dynamo: DynamoLike, table: string, options: AggregateOptions): Promise<WindsportsStats> {
  const counter = new WindsportsCounter(options.now);
  /** E06-REQ-30: at least one item must carry the attribute watch_id (as the CSV must have the column). */
  let watchIdField = false;
  let startKey: Record<string, AttributeValue> | undefined;
  do {
    const input: ScanCommandInput = {
      TableName: table,
      ProjectionExpression: SCAN_PROJECTION,
      ExpressionAttributeNames: SCAN_ATTRIBUTE_NAMES,
      ...(startKey ? { ExclusiveStartKey: startKey } : {}),
    };
    let page: { Items?: Array<Record<string, AttributeValue>>; LastEvaluatedKey?: Record<string, AttributeValue> };
    try {
      page = (await dynamo.send(new ScanCommand(input))) as typeof page;
    } catch (err) {
      throw scanError(err);
    }
    for (const item of page.Items ?? []) {
      if (item.watch_id !== undefined) watchIdField = true;
      const row = Object.fromEntries(WINDSPORTS_COUNTED_FIELDS.map((field) => [field, text(item[field])])) as WindsportsRow;
      counter.add(row);
    }
    startKey = page.LastEvaluatedKey && Object.keys(page.LastEvaluatedKey).length > 0 ? page.LastEvaluatedKey : undefined;
  } while (startKey);

  if (!watchIdField) throw new StatsJobError('MISSING_FIELD_WATCH_ID');
  return statsFromCounter(counter, options);
}
