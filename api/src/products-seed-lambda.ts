// Lambda du-<stage>-products-seed (AD-40): onEvent of the CDK Provider of the custom resource ProductsSeed.
// The four products and their images are bundled at synth time (infra/lib/api-data.ts) as __DU_SEED_DATA__.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { createSeedHandler, type SeedBundle, type SeedEvent } from './products-seed.ts';
import { seedStore, shopBucket, type ObjectClient } from './products-store.ts';

/** Replaced by esbuild (bundling.inject): JSON text of SeedBundle. */
declare const __DU_SEED_DATA__: string;

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`environment variable ${name} is missing`);
  return value;
}

const region = process.env.AWS_REGION;
const documents = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), { marshallOptions: { removeUndefinedValues: true } });
const s3: ObjectClient = new S3Client({ region });

const handle = createSeedHandler({
  store: seedStore(documents, env('TABLE_NAME')),
  bucket: shopBucket(s3, env('BUCKET_NAME')),
  data: JSON.parse(__DU_SEED_DATA__) as SeedBundle,
  now: () => new Date(),
});

export async function handler(event: SeedEvent) {
  return handle(event);
}
