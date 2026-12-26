// AdminStore on the table du-<stage>-orders (arch «Data schema», «Zugriffsmuster»): the order list as a
// Query on GSI1 (newest first, all pages), GetItem and UpdateItem on ORDER# keys. Never PutItem,
// DeleteItem or Scan (AD-17, E04-REQ-61): the role of orders-admin does not allow them either.
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AdminStore } from './admin.ts';
import { orderKey, type DocumentClient } from './dynamo-store.ts';
import type { OrderRecord } from './orders.ts';

export const LIST_INDEX = 'GSI1';

function isConditionFailure(error: unknown): boolean {
  return error instanceof ConditionalCheckFailedException || (error instanceof Error && error.name === 'ConditionalCheckFailedException');
}

export function adminStore(client: DocumentClient, tableName: string): AdminStore {
  async function getOrder(orderNumber: string): Promise<OrderRecord | undefined> {
    const result = await client.send(new GetCommand({ TableName: tableName, Key: orderKey(orderNumber), ConsistentRead: true }));
    return result.Item as OrderRecord | undefined;
  }

  return {
    async listOrders() {
      const orders: OrderRecord[] = [];
      let startKey: Record<string, unknown> | undefined;
      do {
        const page = await client.send(
          new QueryCommand({
            TableName: tableName,
            IndexName: LIST_INDEX,
            KeyConditionExpression: '#pk = :order',
            ExpressionAttributeNames: { '#pk': 'GSI1PK' },
            ExpressionAttributeValues: { ':order': 'ORDER' },
            ScanIndexForward: false,
            ...(startKey ? { ExclusiveStartKey: startKey } : {}),
          }),
        );
        orders.push(...((page.Items ?? []) as OrderRecord[]));
        startKey = page.LastEvaluatedKey;
      } while (startKey);
      return orders;
    },

    getOrder,

    async setStatus(orderNumber, { from, to, at, trackingNumber, cancelReason, cancelNote }) {
      // Optional attributes written in the same update as the status (atomic with the change).
      const extra = [
        ...(trackingNumber ? [{ name: '#tracking', attribute: 'trackingNumber', value: ':tracking', data: trackingNumber }] : []),
        ...(cancelReason ? [{ name: '#cancelReason', attribute: 'cancelReason', value: ':cancelReason', data: cancelReason }] : []),
        ...(cancelNote ? [{ name: '#cancelNote', attribute: 'cancelNote', value: ':cancelNote', data: cancelNote }] : []),
      ];
      try {
        const result = await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: orderKey(orderNumber),
            // AD-19: only when the order exists and still has the status the operator saw.
            ConditionExpression: 'attribute_exists(PK) AND #status = :from',
            UpdateExpression: `SET #status = :to, #timestamps.#to = :at, #version = #version + :one${extra.map((e) => `, ${e.name} = ${e.value}`).join('')}`,
            ExpressionAttributeNames: {
              '#status': 'status',
              '#timestamps': 'timestamps',
              '#to': to,
              '#version': 'version',
              ...Object.fromEntries(extra.map((e) => [e.name, e.attribute])),
            },
            ExpressionAttributeValues: { ':from': from, ':to': to, ':at': at, ':one': 1, ...Object.fromEntries(extra.map((e) => [e.value, e.data])) },
            ReturnValues: 'ALL_NEW',
          }),
        );
        return { ok: true, order: result.Attributes as OrderRecord };
      } catch (error) {
        if (!isConditionFailure(error)) throw error;
        return { ok: false, reason: (await getOrder(orderNumber)) ? 'status_conflict' : 'not_found' };
      }
    },

    async updateFlags(orderNumber, flags) {
      const keys = (['knownPerson', 'isTest'] as const).filter((key) => flags[key] !== undefined);
      try {
        const result = await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: orderKey(orderNumber),
            ConditionExpression: 'attribute_exists(PK)',
            UpdateExpression: `SET ${keys.map((key) => `#${key} = :${key}`).join(', ')}`,
            ExpressionAttributeNames: Object.fromEntries(keys.map((key) => [`#${key}`, key])),
            ExpressionAttributeValues: Object.fromEntries(keys.map((key) => [`:${key}`, flags[key]])),
            ReturnValues: 'ALL_NEW',
          }),
        );
        return result.Attributes as OrderRecord;
      } catch (error) {
        if (isConditionFailure(error)) return undefined;
        throw error;
      }
    },

    async appendMailLog(orderNumber, entries) {
      const result = await client.send(
        new UpdateCommand({
          TableName: tableName,
          Key: orderKey(orderNumber),
          UpdateExpression: 'SET #mailLog = list_append(if_not_exists(#mailLog, :empty), :entries)',
          ConditionExpression: 'attribute_exists(PK)',
          ExpressionAttributeNames: { '#mailLog': 'mailLog' },
          ExpressionAttributeValues: { ':empty': [], ':entries': [...entries] },
          ReturnValues: 'ALL_NEW',
        }),
      );
      return result.Attributes as OrderRecord;
    },
  };
}
