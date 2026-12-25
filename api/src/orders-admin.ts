// Lambda du-<stage>-orders-admin: every route below /api/admin/ behind the JWT authorizer of API Gateway
// (HTTP API, payload 2.0) and CloudFront /api/admin/* (AD-17, AD-21, E04-REQ-25). Mail templates and the
// Twint QR image are bundled at synth time (infra/lib/api-data.ts) as __DU_API_DATA__, like orders-public;
// table and sender come from the environment.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createAdminHandler, type AdminRequest } from './admin.ts';
import { adminStore } from './admin-store.ts';
import type { ApiData } from './orders-public.ts';
import type { HttpResponse } from './orders.ts';
import { sesMailer } from './ses-mailer.ts';

/** Replaced by esbuild (bundling.inject): JSON text of ApiData. */
declare const __DU_API_DATA__: string;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`environment variable ${name} is missing`);
  return value;
}

const data = JSON.parse(__DU_API_DATA__) as ApiData;
const region = process.env.AWS_REGION;
const documents = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
  marshallOptions: { removeUndefinedValues: true },
});

const handle = createAdminHandler({
  store: adminStore(documents, env('TABLE_NAME')),
  mailer: sesMailer(new SESv2Client({ region }), { from: env('MAIL_FROM') }),
  templates: data.templates,
  qrPng: Buffer.from(data.twintQrPngBase64, 'base64'),
  now: () => new Date(),
  siteUrl: env('SITE_URL'),
});

export async function handler(event: AdminRequest): Promise<HttpResponse> {
  return handle({ routeKey: event.routeKey, pathParameters: event.pathParameters, body: event.body ?? null, isBase64Encoded: event.isBase64Encoded });
}
