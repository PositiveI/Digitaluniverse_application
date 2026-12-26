// Small fake of the DynamoDB client for the table reader (Story 6.2): serves Scan pages from a list of
// items, honours the projection (only the attributes named in ExpressionAttributeNames come back) and
// records every ScanCommand input. Items hold invented values only.
import { ScanCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';

export type Item = Record<string, AttributeValue>;

/** Item of string attributes, as windsports-ingest and the 6.1 import store them. */
export const item = (fields: Record<string, string>): Item =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, { S: value }]));

export interface FakeDynamoOptions {
  /** Items per page; pages are linked by LastEvaluatedKey = { id } of the last item of a page. */
  readonly pageSize?: number;
  /** Error to throw on the scan of page `failOnPage` (0-based). */
  readonly error?: Error;
  readonly failOnPage?: number;
}

export function fakeDynamo(items: readonly Item[], options: FakeDynamoOptions = {}) {
  const pageSize = options.pageSize ?? Math.max(items.length, 1);
  const scans: Array<Record<string, unknown>> = [];
  const dynamo = {
    async send(command: ScanCommand) {
      if (!(command instanceof ScanCommand)) throw new Error('fake supports ScanCommand only');
      const input = command.input as unknown as Record<string, unknown>;
      scans.push(input);
      const page = scans.length - 1;
      if (options.error && page === (options.failOnPage ?? 0)) throw options.error;
      const startKey = input.ExclusiveStartKey as Item | undefined;
      const start = startKey ? items.findIndex((i) => i.id?.S === startKey.id?.S) + 1 : 0;
      const names = Object.values((input.ExpressionAttributeNames ?? {}) as Record<string, string>);
      const slice = items.slice(start, start + pageSize).map((i) =>
        names.length > 0 ? Object.fromEntries(Object.entries(i).filter(([name]) => names.includes(name))) : i,
      );
      const last = start + pageSize < items.length ? { id: items[start + pageSize - 1].id } : undefined;
      return { Items: slice, Count: slice.length, ...(last ? { LastEvaluatedKey: last } : {}) };
    },
  };
  return { dynamo, scans };
}

/** AWS SDK-like error whose message carries values that must never leave the job. */
export const dynamoError = (name: string, status = 400) =>
  Object.assign(new Error(`${name}: table windsports-events item fx-live-watch-1 46.4552`), { name, $metadata: { httpStatusCode: status } });
