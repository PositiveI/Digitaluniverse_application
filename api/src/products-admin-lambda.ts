// Lambda du-<stage>-products-admin (AD-39, Stories 2.4 and 2.5): /api/admin/products*, /api/admin/catalog/* behind
// the JWT authorizer of API Gateway (HTTP API, payload 2.0) and CloudFront /api/admin/*. Table, shop bucket
// and the www rules (stage prod) come from the environment; nothing is bundled.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { HttpResponse } from './orders.ts';
import { actorOf, createProductsHandler } from './products-admin.ts';
import { productsStore, shopBucket } from './products-store.ts';

interface ProductsEvent {
  readonly routeKey: string;
  readonly pathParameters?: Record<string, string | undefined>;
  readonly headers?: Record<string, string | undefined>;
  readonly body?: string;
  readonly isBase64Encoded?: boolean;
  readonly requestContext?: { readonly authorizer?: { readonly jwt?: { readonly claims?: Record<string, unknown> } } };
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`environment variable ${name} is missing`);
  return value;
}

const region = process.env.AWS_REGION;
const documents = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
  marshallOptions: { removeUndefinedValues: true },
});

// The S3 client carries the region of the Lambda (= region of the shop bucket): presigned POSTs (Story 2.5,
// AD-36) point at the regional endpoint https://<bucket>.s3.<region>.amazonaws.com/ and are signed for it.
const handle = createProductsHandler({
  store: productsStore(documents, env('TABLE_NAME')),
  bucket: shopBucket(new S3Client({ region: env('AWS_REGION') }), env('BUCKET_NAME')),
  now: () => new Date(),
  wwwRules: process.env.WWW_RULES === 'true',
});

export async function handler(event: ProductsEvent): Promise<HttpResponse> {
  return handle({
    routeKey: event.routeKey,
    pathParameters: event.pathParameters,
    headers: event.headers,
    body: event.body ?? null,
    isBase64Encoded: event.isBase64Encoded,
    actor: actorOf(event),
  });
}
