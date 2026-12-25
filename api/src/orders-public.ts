// Lambda du-<stage>-orders-public: POST /api/orders behind API Gateway (HTTP API, payload 2.0) and
// CloudFront /api/* (AD-16, AD-17). Catalogue, mail templates and the Twint QR image are bundled at
// synth time (infra/lib/api-data.ts) as __DU_API_DATA__; table and sender come from the environment.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { SESv2Client } from '@aws-sdk/client-sesv2';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { CatalogEntry } from '../../shared/src/products.ts';
import { dynamoStore } from './dynamo-store.ts';
import type { MailTemplates } from './mail-render.ts';
import { createOrderHandler, type HttpResponse } from './orders.ts';
import { sesMailer } from './ses-mailer.ts';

/** Replaced by esbuild (bundling.define): JSON text of ApiData. */
declare const __DU_API_DATA__: string;

export interface ApiData {
  readonly catalog: readonly CatalogEntry[];
  readonly templates: MailTemplates;
  readonly twintQrPngBase64: string;
}

/** Minimal API Gateway HTTP API event (payload format 2.0). */
interface HttpApiEvent {
  readonly headers?: Record<string, string | undefined>;
  readonly body?: string;
  readonly isBase64Encoded?: boolean;
}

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

const handle = createOrderHandler({
  store: dynamoStore(documents, env('TABLE_NAME')),
  mailer: sesMailer(new SESv2Client({ region }), { from: env('MAIL_FROM') }),
  catalog: data.catalog,
  templates: data.templates,
  qrPng: Buffer.from(data.twintQrPngBase64, 'base64'),
  now: () => new Date(),
  siteUrl: env('SITE_URL'),
  operatorEmail: env('OPERATOR_EMAIL'),
});

export async function handler(event: HttpApiEvent): Promise<HttpResponse> {
  return handle({ headers: event.headers ?? {}, body: event.body ?? null, isBase64Encoded: event.isBase64Encoded });
}
