// Lambda du-<stage>-windsports-admin (Story 6.3, AD-43, AD-44): GET /api/admin/windsports behind the JWT
// authorizer of API Gateway (HTTP API, payload 2.0) and CloudFront /api/admin/*. Reads the table
// windsports-events of the stack windsports-backend (name from the environment, set by CDK from
// shared/src/windsports-events.ts); its role may only Scan and Query that table.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { HttpResponse } from './orders.ts';
import { createWindsportsHandler } from './windsports-admin.ts';

interface WindsportsEvent {
  readonly routeKey: string;
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`environment variable ${name} is missing`);
  return value;
}

const handle = createWindsportsHandler({
  dynamo: new DynamoDBClient({ region: process.env.AWS_REGION }),
  table: env('WINDSPORTS_TABLE'),
  now: () => new Date(),
});

export async function handler(event: WindsportsEvent): Promise<HttpResponse> {
  return handle({ routeKey: event.routeKey });
}
