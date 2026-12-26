// Lambda windsports-ingest (E06, Story 6.1; AD-42) behind POST /statistic of the REST API
// windsports-statistics. Writes every call exactly once to windsports-events (PutItem with
// attribute_not_exists(id)), answers like windsports-data and, while CSV_ENABLED is true, appends the
// new item to daten.csv. Logs carry only outcomes and error names, never a field value (E06-REQ-09).
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import type { WindsportsEvent } from '../../shared/src/windsports-events.ts';
import { appendCsvRow, CsvAppendError, type CsvTarget, type S3Like } from './csv-append.ts';
import {
  errorName,
  parseBody,
  RESPONSE_FAILED,
  RESPONSE_OK,
  sdkAttempts,
  toEvent,
  type ProxyEvent,
  type ProxyResponse,
} from './ingest.ts';

export interface IngestConfig {
  readonly tableName: string;
  /** Double writing to daten.csv (E06-REQ-07); undefined when switched off. */
  readonly csv?: CsvTarget;
}

/** The part of the DynamoDB client the Lambda uses; tests pass a fake. */
export interface DynamoLike {
  send(command: PutItemCommand): Promise<unknown>;
}

export interface Logger {
  log(line: string): void;
  error(line: string): void;
}

export interface IngestDeps {
  readonly dynamo: DynamoLike;
  readonly s3: S3Like;
  readonly config: IngestConfig;
  readonly logger?: Logger;
}

export interface LambdaContext {
  readonly awsRequestId: string;
}

export class ConfigError extends Error {}

/** Configuration from the environment set by CDK (infra/lib/windsports-backend.ts). */
export function configFromEnv(env: Record<string, string | undefined>): IngestConfig {
  const value = (name: string) => {
    const v = env[name]?.trim();
    if (!v) throw new ConfigError(`CONFIG_${name}`);
    return v;
  };
  const tableName = value('TABLE_NAME');
  const switchValue = (env.CSV_ENABLED ?? '').trim().toLowerCase();
  if (switchValue !== 'true' && switchValue !== 'false') throw new ConfigError('CONFIG_CSV_ENABLED');
  if (switchValue === 'false') return { tableName };
  return { tableName, csv: { bucket: value('CSV_BUCKET'), key: value('CSV_KEY') } };
}

const line = (fields: Record<string, string | number | boolean>) => JSON.stringify(fields);

/**
 * Outcome of the conditional PutItem: `created` (new item), `duplicate` (an item with this id existed
 * before, E06-REQ-03) or `retried`: the condition failed on a retry of the SDK, so the first attempt of
 * this call most likely wrote the item and only its answer got lost (timeout or 500 after the write).
 */
type PutOutcome = 'created' | 'duplicate' | 'retried';

async function putEvent(dynamo: DynamoLike, tableName: string, event: WindsportsEvent): Promise<PutOutcome> {
  try {
    await dynamo.send(
      new PutItemCommand({
        TableName: tableName,
        Item: Object.fromEntries(Object.entries(event).map(([name, value]) => [name, { S: value }])),
        ConditionExpression: 'attribute_not_exists(id)',
      }),
    );
    return 'created';
  } catch (err) {
    if (errorName(err) === 'ConditionalCheckFailedException') return (sdkAttempts(err) ?? 1) > 1 ? 'retried' : 'duplicate';
    throw err;
  }
}

/** One call of POST /statistic. */
export async function ingest(event: ProxyEvent | null | undefined, context: LambdaContext, deps: IngestDeps): Promise<ProxyResponse> {
  const logger = deps.logger ?? console;
  const parsed = parseBody(event);
  if (!parsed.ok) {
    logger.log(line({ msg: 'rejected', statusCode: parsed.response.statusCode }));
    return parsed.response;
  }
  const item = toEvent(parsed.body, context.awsRequestId);

  let outcome: PutOutcome;
  try {
    outcome = await putEvent(deps.dynamo, deps.config.tableName, item);
  } catch (err) {
    // E06-REQ-06: no item, no CSV row; only the error name is logged.
    logger.error(line({ msg: 'put failed', error: errorName(err) }));
    return RESPONSE_FAILED;
  }
  if (outcome === 'duplicate') {
    // E06-REQ-03/04/07: the existing item stays, no CSV row, the app gets the usual success.
    logger.log(line({ msg: 'duplicate' }));
    return RESPONSE_OK;
  }
  // `retried`: the item is in the table, most likely from the first attempt of this very call; the CSV row is
  // appended as for a new item. A missing row would change the CSV figures (E06-REQ-32); a second row of the
  // same id (only if the app really sent the id twice within the retry) changes none, the first row counts.
  if (outcome === 'retried') logger.log(line({ msg: 'put retried, condition failed' }));

  if (deps.config.csv) {
    try {
      const { attempts } = await appendCsvRow(deps.s3, deps.config.csv, item);
      logger.log(line({ msg: 'recorded', csv: true, attempts }));
    } catch (err) {
      // E06-REQ-08: the item stays and the app gets the success; the failure shows only in the log.
      const code = err instanceof CsvAppendError ? err.code : `UNEXPECTED_${errorName(err)}`;
      logger.error(line({ msg: 'csv append failed', code }));
    }
  } else {
    logger.log(line({ msg: 'recorded', csv: false }));
  }
  return RESPONSE_OK;
}

let dynamo: DynamoDBClient | undefined;
let s3: S3Client | undefined;

/** Lambda entry (windsports-ingest). */
export async function handler(event: ProxyEvent | null | undefined, context: LambdaContext): Promise<ProxyResponse> {
  let config: IngestConfig;
  try {
    config = configFromEnv(process.env);
  } catch (err) {
    console.error(line({ msg: 'config error', code: err instanceof ConfigError ? err.message : errorName(err) }));
    return RESPONSE_FAILED;
  }
  dynamo ??= new DynamoDBClient({});
  s3 ??= new S3Client({});
  return ingest(event, context, { dynamo, s3, config });
}
