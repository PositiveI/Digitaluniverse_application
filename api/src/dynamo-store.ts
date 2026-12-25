// OrderStore on the table du-<stage>-orders (arch «Data schema»). Only GetItem, PutItem (in a
// transaction) and UpdateItem on keys IDEMP#, COUNTER# and ORDER#; never Query, Scan or DeleteItem (AD-17).
import { GetCommand, TransactWriteCommand, UpdateCommand, type DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { IdempotencyRecord, MailLogEntry, OrderRecord, OrderStore } from './orders.ts';

/** The part of the document client the store uses (tests pass a fake). */
export type DocumentClient = Pick<DynamoDBDocumentClient, 'send'>;

export const idempotencyKey = (key: string) => ({ PK: `IDEMP#${key}`, SK: 'IDEMP' });
export const counterKey = (year: number) => ({ PK: `COUNTER#ORDER#${year}`, SK: 'COUNTER' });
export const orderKey = (orderNumber: string) => ({ PK: `ORDER#${orderNumber}`, SK: 'ORDER' });

interface CancellationReason {
  Code?: string;
}

function cancellationReasons(error: unknown): CancellationReason[] | undefined {
  if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') return undefined;
  return (error as Error & { CancellationReasons?: CancellationReason[] }).CancellationReasons ?? [];
}

export function dynamoStore(client: DocumentClient, tableName: string): OrderStore {
  return {
    async getIdempotency(key) {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: idempotencyKey(key), ConsistentRead: true }));
      const item = result.Item;
      if (!item) return undefined;
      return { orderNumber: String(item.orderNumber), bodyHash: String(item.bodyHash) };
    },

    async getOrder(orderNumber) {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: orderKey(orderNumber), ConsistentRead: true }));
      return result.Item as OrderRecord | undefined;
    },

    async nextOrderNumber(year) {
      const result = await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: counterKey(year),
          UpdateExpression: 'ADD #last :one',
          ExpressionAttributeNames: { '#last': 'last' },
          ExpressionAttributeValues: { ':one': 1 },
          ReturnValues: 'UPDATED_NEW',
        }),
      );
      const last = result.Attributes?.last;
      if (typeof last !== 'number') throw new Error('order counter returned no number');
      return last;
    },

    async putOrder(order: OrderRecord, idempotency: IdempotencyRecord) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: tableName,
                  Item: {
                    ...idempotencyKey(idempotency.key),
                    orderNumber: idempotency.orderNumber,
                    bodyHash: idempotency.bodyHash,
                    expireAt: idempotency.expireAt,
                  },
                  ConditionExpression: 'attribute_not_exists(PK)',
                },
              },
              { Put: { TableName: tableName, Item: { ...order }, ConditionExpression: 'attribute_not_exists(PK)' } },
            ],
          }),
        );
        return 'ok';
      } catch (error) {
        const reasons = cancellationReasons(error);
        if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return 'idempotency_exists';
        throw error;
      }
    },

    async appendMailLog(orderNumber: string, entries: readonly MailLogEntry[]) {
      if (entries.length === 0) return;
      await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: orderKey(orderNumber),
          UpdateExpression: 'SET #mailLog = list_append(if_not_exists(#mailLog, :empty), :entries)',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#mailLog': 'mailLog' },
          ExpressionAttributeValues: { ':empty': [], ':entries': [...entries] },
        }),
      );
    },
  };
}
