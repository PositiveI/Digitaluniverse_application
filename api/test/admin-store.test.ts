// AdminStore on DynamoDB (arch «Zugriffsmuster», AD-17, AD-19): the list as Query on GSI1 descending over
// all pages, the status change as one UpdateItem under the condition status = from (ALL_NEW), flags and
// mailLog as conditional updates; never PutItem, DeleteItem or Scan.
import { readFileSync } from 'node:fs';
import { GetCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { adminStore } from '../src/admin-store.ts';

function fakeClient(answer: (command: { input: Record<string, unknown> }) => unknown = () => ({})) {
  const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      commands.push({ name: command.constructor.name, input: command.input });
      return answer(command);
    },
  };
  return { client: client as never, commands };
}

const conditionFailed = () => Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });

describe('adminStore', () => {
  it('lists with a Query on GSI1, newest first, following every page', async () => {
    let page = 0;
    const { client, commands } = fakeClient(() => {
      page += 1;
      return page === 1 ? { Items: [{ orderNumber: 'b' }], LastEvaluatedKey: { PK: 'x' } } : { Items: [{ orderNumber: 'a' }] };
    });
    const orders = await adminStore(client, 'du-test-orders').listOrders();
    expect(orders.map((o) => o.orderNumber)).toEqual(['b', 'a']);
    expect(commands.map((c) => c.name)).toEqual(['QueryCommand', 'QueryCommand']);
    expect(commands[0].input).toMatchObject({
      TableName: 'du-test-orders',
      IndexName: 'GSI1',
      KeyConditionExpression: '#pk = :order',
      ExpressionAttributeNames: { '#pk': 'GSI1PK' },
      ExpressionAttributeValues: { ':order': 'ORDER' },
      ScanIndexForward: false,
    });
    expect(commands[0].input.ExclusiveStartKey).toBeUndefined();
    expect(commands[1].input.ExclusiveStartKey).toEqual({ PK: 'x' });
  });

  it('sets the status with one conditional UpdateItem and returns ALL_NEW', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: { orderNumber: 'DU-2027-0001', status: 'shipped' } }));
    const result = await adminStore(client, 't').setStatus('DU-2027-0001', { from: 'production', to: 'shipped', at: '2027-01-20T10:00:00.000Z', trackingNumber: '99' });
    expect(result).toEqual({ ok: true, order: { orderNumber: 'DU-2027-0001', status: 'shipped' } });
    expect(commands).toHaveLength(1);
    expect(commands[0].name).toBe('UpdateCommand');
    expect(commands[0].input).toMatchObject({
      Key: { PK: 'ORDER#DU-2027-0001', SK: 'ORDER' },
      ConditionExpression: 'attribute_exists(PK) AND #status = :from',
      UpdateExpression: 'SET #status = :to, #timestamps.#to = :at, #version = #version + :one, #tracking = :tracking',
      ExpressionAttributeNames: { '#status': 'status', '#timestamps': 'timestamps', '#to': 'shipped', '#version': 'version', '#tracking': 'trackingNumber' },
      ExpressionAttributeValues: { ':from': 'production', ':to': 'shipped', ':at': '2027-01-20T10:00:00.000Z', ':one': 1, ':tracking': '99' },
      ReturnValues: 'ALL_NEW',
    });
  });

  it('without tracking number the update does not touch trackingNumber', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: {} }));
    await adminStore(client, 't').setStatus('DU-2027-0001', { from: 'ordered', to: 'paid', at: 'x' });
    expect(commands[0].input.UpdateExpression).toBe('SET #status = :to, #timestamps.#to = :at, #version = #version + :one');
    expect(JSON.stringify(commands[0].input)).not.toContain('tracking');
    expect(JSON.stringify(commands[0].input)).not.toContain('cancel');
  });

  it('Storno-Grund: reason and note are written in the same conditional UpdateItem as the status', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: { orderNumber: 'DU-2027-0001', status: 'cancelled' } }));
    await adminStore(client, 't').setStatus('DU-2027-0001', { from: 'ordered', to: 'cancelled', at: 'x', cancelReason: 'customer_request', cancelNote: 'Gern wieder.' });
    expect(commands).toHaveLength(1);
    expect(commands[0].input).toMatchObject({
      ConditionExpression: 'attribute_exists(PK) AND #status = :from',
      UpdateExpression: 'SET #status = :to, #timestamps.#to = :at, #version = #version + :one, #cancelReason = :cancelReason, #cancelNote = :cancelNote',
      ExpressionAttributeNames: { '#status': 'status', '#timestamps': 'timestamps', '#to': 'cancelled', '#version': 'version', '#cancelReason': 'cancelReason', '#cancelNote': 'cancelNote' },
      ExpressionAttributeValues: { ':from': 'ordered', ':to': 'cancelled', ':at': 'x', ':one': 1, ':cancelReason': 'customer_request', ':cancelNote': 'Gern wieder.' },
    });
  });

  it('Storno-Grund without note: only the reason is written', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: {} }));
    await adminStore(client, 't').setStatus('DU-2027-0001', { from: 'ordered', to: 'cancelled', at: 'x', cancelReason: 'unpaid' });
    expect(commands[0].input.UpdateExpression).toBe('SET #status = :to, #timestamps.#to = :at, #version = #version + :one, #cancelReason = :cancelReason');
    expect(JSON.stringify(commands[0].input)).not.toContain('cancelNote');
  });

  it('a failed condition is status_conflict when the order exists, not_found otherwise', async () => {
    const existing = fakeClient((c) => {
      if (c instanceof UpdateCommand) throw conditionFailed();
      return { Item: { orderNumber: 'DU-2027-0001' } };
    });
    expect(await adminStore(existing.client, 't').setStatus('DU-2027-0001', { from: 'ordered', to: 'paid', at: 'x' })).toEqual({ ok: false, reason: 'status_conflict' });
    expect(existing.commands.map((c) => c.name)).toEqual(['UpdateCommand', 'GetCommand']);

    const missing = fakeClient((c) => {
      if (c instanceof UpdateCommand) throw conditionFailed();
      return {};
    });
    expect(await adminStore(missing.client, 't').setStatus('DU-2027-0009', { from: 'ordered', to: 'paid', at: 'x' })).toEqual({ ok: false, reason: 'not_found' });
  });

  it('other errors are thrown', async () => {
    const { client } = fakeClient(() => {
      throw Object.assign(new Error('x'), { name: 'InternalServerError' });
    });
    await expect(adminStore(client, 't').setStatus('DU-2027-0001', { from: 'ordered', to: 'paid', at: 'x' })).rejects.toThrow();
  });

  it('updates only the given flags, only on an existing order', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: { knownPerson: true } }));
    expect(await adminStore(client, 't').updateFlags('DU-2027-0001', { knownPerson: true })).toEqual({ knownPerson: true });
    expect(commands[0].input).toMatchObject({
      ConditionExpression: 'attribute_exists(PK)',
      UpdateExpression: 'SET #knownPerson = :knownPerson',
      ExpressionAttributeNames: { '#knownPerson': 'knownPerson' },
      ExpressionAttributeValues: { ':knownPerson': true },
      ReturnValues: 'ALL_NEW',
    });
    const missing = fakeClient(() => {
      throw conditionFailed();
    });
    expect(await adminStore(missing.client, 't').updateFlags('DU-2027-0009', { isTest: true })).toBeUndefined();
  });

  it('appends to mailLog with list_append and returns the order', async () => {
    const { client, commands } = fakeClient(() => ({ Attributes: { mailLog: [1, 2] } }));
    expect(await adminStore(client, 't').appendMailLog('DU-2027-0001', [{ template: 'paid', at: 'x', ok: true }])).toEqual({ mailLog: [1, 2] });
    expect(commands[0].input).toMatchObject({ UpdateExpression: 'SET #mailLog = list_append(if_not_exists(#mailLog, :empty), :entries)', ReturnValues: 'ALL_NEW' });
  });

  it('reads the order with a consistent GetItem', async () => {
    const { client, commands } = fakeClient(() => ({ Item: { orderNumber: 'DU-2027-0001' } }));
    expect(await adminStore(client, 't').getOrder('DU-2027-0001')).toEqual({ orderNumber: 'DU-2027-0001' });
    expect(commands[0]).toMatchObject({ name: 'GetCommand', input: { Key: { PK: 'ORDER#DU-2027-0001', SK: 'ORDER' }, ConsistentRead: true } });
  });

  it('the source uses no PutItem, DeleteItem, Scan or BatchWrite (AD-17, E04-REQ-61)', () => {
    const source = readFileSync(new URL('../src/admin-store.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/PutCommand|DeleteCommand|ScanCommand|BatchWrite|TransactWrite/);
    expect(GetCommand && QueryCommand).toBeTruthy();
  });
});
