// E04 Story 2.2/2.3: du-<stage>-api (AD-16, AD-17, AD-18, AD-21, E04-REQ-24/25/34/37/58/61): table, Lambdas
// orders-public and orders-admin with least privilege, HTTP API with throttling and JWT authorizer, admin
// user pool, CloudFront /api/admin/* and /api/* plus admin/config.json in du-<stage>-web, SES identity in du-shared.
// Story 2.4 (AD-34, AD-37, AD-39, AD-40): shop bucket, products-admin, products-seed with the custom resource
// ProductsSeed, orders-public reading products, CloudFront /data/shop/* before /data/*.
// Story 6.3 (AD-43, AD-44, E06-REQ-34 to E06-REQ-36): windsports-admin behind GET /api/admin/windsports, only
// Scan and Query on windsports-events (by name), nothing on the order table or the shop bucket.
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadApiData, loadSeedData, writeDataModule } from '../lib/api-data.ts';
import { API_BURST_LIMIT, API_RATE_LIMIT } from '../lib/api-stage.ts';
import { buildDuApp } from '../lib/du-app.ts';

type Statement = { Sid?: string; Action: string | string[]; Resource: unknown; Condition?: unknown };

/** Statements of the inline policies attached to the role of a Lambda function. */
function roleStatements(template: Template, functionName: string): Statement[] {
  const fn = Object.values(template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: functionName } }))[0];
  const roleId = fn.Properties.Role['Fn::GetAtt'][0];
  return Object.values(template.findResources('AWS::IAM::Policy'))
    .filter((p) => JSON.stringify(p.Properties.Roles).includes(`"${roleId}"`))
    .flatMap((p) => p.Properties.PolicyDocument.Statement);
}
const actionsOf = (statements: Statement[]) => statements.flatMap((s) => [s.Action].flat()).sort();

let stacks: ReturnType<typeof buildDuApp>;
let outdir: string;
let api: Template;
let prodApi: Template;
let web: Template;
let prodWeb: Template;
let shared: Template;

beforeAll(() => {
  const siteDir = mkdtempSync(join(tmpdir(), 'du-site-api-'));
  writeFileSync(join(siteDir, '404.html'), '<!doctype html>');
  const cdkJson = JSON.parse(readFileSync(fileURLToPath(new URL('../cdk.json', import.meta.url)), 'utf8'));
  const app = new App({ context: cdkJson.context });
  stacks = buildDuApp(app, { siteDir });
  outdir = app.outdir;
  api = Template.fromStack(stacks.testApi.stack);
  prodApi = Template.fromStack(stacks.prodApi.stack);
  web = Template.fromStack(stacks.test.webStack);
  prodWeb = Template.fromStack(stacks.prod.webStack);
  shared = Template.fromStack(stacks.shared);
});

describe('orders table', () => {
  it('du-<stage>-orders: on demand, PITR, deletion protection, retained, TTL expireAt, GSI1', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      template.hasResource('AWS::DynamoDB::Table', {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
        Properties: Match.objectLike({
          TableName: `du-${stage}-orders`,
          BillingMode: 'PAY_PER_REQUEST',
          DeletionProtectionEnabled: true,
          PointInTimeRecoverySpecification: Match.objectLike({ PointInTimeRecoveryEnabled: true }),
          TimeToLiveSpecification: { AttributeName: 'expireAt', Enabled: true },
          KeySchema: [
            { AttributeName: 'PK', KeyType: 'HASH' },
            { AttributeName: 'SK', KeyType: 'RANGE' },
          ],
          GlobalSecondaryIndexes: [
            Match.objectLike({
              IndexName: 'GSI1',
              KeySchema: [
                { AttributeName: 'GSI1PK', KeyType: 'HASH' },
                { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
              ],
            }),
          ],
        }),
      });
    }
  });
});

describe('orders-public Lambda', () => {
  it('Node 26 on arm64, 256 MB, 10 s, environment without secrets', () => {
    api.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'du-test-orders-public',
      Runtime: 'nodejs26.x',
      Architectures: ['arm64'],
      MemorySize: 256,
      Timeout: 10,
      Environment: {
        Variables: Match.objectLike({
          TABLE_NAME: Match.anyValue(),
          MAIL_FROM: 'Digital Universe <info@digitaluniverse.ch>',
          SITE_URL: 'https://test.digitaluniverse.ch',
          OPERATOR_EMAIL: 'info@digitaluniverse.ch',
        }),
      },
    });
    prodApi.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'du-prod-orders-public',
      Environment: { Variables: Match.objectLike({ SITE_URL: 'https://www.digitaluniverse.ch' }) },
    });
  });

  it('E04-REQ-34: logs are kept 30 days', () => {
    api.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: '/aws/lambda/du-test-orders-public', RetentionInDays: 30 });
  });

  it('AD-17: may only get, put and update items with IDEMP#, COUNTER# and ORDER# keys, read products, and send from the domain', () => {
    const statements = roleStatements(api, 'du-test-orders-public');
    const actions = actionsOf(statements);
    expect(actions).toEqual(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:GetItem', 'dynamodb:BatchGetItem', 'ses:SendEmail'].sort());
    // AD-37, Story 2.4: products only read, in an own statement, only PRODUCT (never PRODUCTLOG# or CATALOG).
    const products = statements.find((s) => s.Sid === 'ProductsReadOnly')!;
    expect([products.Action].flat().sort()).toEqual(['dynamodb:BatchGetItem', 'dynamodb:GetItem']);
    expect(products.Condition).toEqual({ 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['PRODUCT'] } });
    for (const forbidden of ['dynamodb:Query', 'dynamodb:Scan', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem', 'dynamodb:*', 'ses:*']) {
      expect(actions).not.toContain(forbidden);
    }
    const dynamo = statements.find((s) => s.Sid === 'OrdersTableCreateOnly')!;
    expect(dynamo.Condition).toEqual({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['IDEMP#*', 'COUNTER#*', 'ORDER#*'] },
    });
    const ses = statements.find((s) => s.Sid === 'SendFromDomainIdentity')!;
    expect(JSON.stringify(ses.Resource)).toContain(':identity/digitaluniverse.ch');
  });

  it('bundles the mail templates and the QR from content/, no catalogue any more (AD-37)', () => {
    const data = loadApiData();
    expect(Object.keys(data).sort()).toEqual(['templates', 'twintQrPngBase64']);
    expect(Object.keys(data.templates).sort()).toEqual(
      ['cancelled', 'ordered', 'paid', 'production', 'shipped'].flatMap((n) => [`${n}.de`, `${n}.en`]).concat('operator-new-order.de').sort(),
    );
    expect(Buffer.from(data.twintQrPngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG');
    const file = writeDataModule('__DU_API_DATA__', data, mkdtempSync(join(tmpdir(), 'du-api-data-')));
    expect(readFileSync(file, 'utf8')).toMatch(/^export const __DU_API_DATA__ = "/m);
    expect(() => writeDataModule('process', data)).toThrow();
  });

  it('loadApiData refuses a missing QR image', () => {
    const empty = mkdtempSync(join(tmpdir(), 'du-content-'));
    expect(() => loadApiData(empty)).toThrow();
  });
});

describe('orders-admin Lambda (Story 2.3)', () => {
  it('Node 26 on arm64, 256 MB, 10 s, logs 30 days, environment without secrets', () => {
    for (const [template, stage, site] of [[api, 'test', 'https://test.digitaluniverse.ch'], [prodApi, 'prod', 'https://www.digitaluniverse.ch']] as const) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `du-${stage}-orders-admin`,
        Runtime: 'nodejs26.x',
        Architectures: ['arm64'],
        MemorySize: 256,
        Timeout: 10,
        Environment: { Variables: { TABLE_NAME: Match.anyValue(), MAIL_FROM: 'Digital Universe <info@digitaluniverse.ch>', SITE_URL: site } },
      });
      template.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: `/aws/lambda/du-${stage}-orders-admin`, RetentionInDays: 30 });
    }
  });

  it('AD-17: Query on GSI1 only, GetItem/UpdateItem on ORDER# keys, SendEmail from the domain; never Put, Delete or Scan', () => {
    const statements = roleStatements(api, 'du-test-orders-admin');
    const actions = actionsOf(statements);
    expect(actions).toEqual(['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:UpdateItem', 'ses:SendEmail'].sort());
    for (const forbidden of ['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:Scan', 'dynamodb:BatchWriteItem', 'dynamodb:*', 'ses:*']) {
      expect(actions).not.toContain(forbidden);
    }
    const query = statements.find((s) => s.Sid === 'OrdersListQuery')!;
    expect(JSON.stringify(query.Resource)).toContain('/index/GSI1');
    const readUpdate = statements.find((s) => s.Sid === 'OrdersReadUpdate')!;
    expect(readUpdate.Condition).toEqual({ 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['ORDER#*'] } });
    expect(JSON.stringify(statements.find((s) => s.Sid === 'SendFromDomainIdentity')!.Resource)).toContain(':identity/digitaluniverse.ch');
  });

  it('AD-17: orders-public still has no Query, Scan or DeleteItem', () => {
    const actions = actionsOf(roleStatements(api, 'du-test-orders-public'));
    for (const forbidden of ['dynamodb:Query', 'dynamodb:Scan', 'dynamodb:DeleteItem']) expect(actions).not.toContain(forbidden);
  });
});

describe('Story 2.4: shop bucket, products-admin and seed (AD-34, AD-39, AD-40)', () => {
  it('E04-REQ-62: du-<stage>-api holds ShopBucket, products-admin, products-seed and the custom resource ProductsSeed', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      template.hasResource('AWS::S3::Bucket', {
        DeletionPolicy: 'Retain',
        Properties: Match.objectLike({
          PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
          BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
          VersioningConfiguration: { Status: 'Enabled' },
          OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
          LifecycleConfiguration: { Rules: [Match.objectLike({ NoncurrentVersionExpiration: { NoncurrentDays: 30 }, Status: 'Enabled' })] },
        }),
      });
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `du-${stage}-products-admin`,
        Runtime: 'nodejs26.x',
        Architectures: ['arm64'],
        MemorySize: 256,
        Timeout: 10,
        Environment: { Variables: { TABLE_NAME: Match.anyValue(), BUCKET_NAME: Match.anyValue(), WWW_RULES: String(stage === 'prod') } },
      });
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `du-${stage}-products-seed`, Timeout: 60, Architectures: ['arm64'] });
      template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: `du-${stage}-orders-public`, Environment: { Variables: Match.objectLike({ WWW_RULES: String(stage === 'prod') }) } });
      for (const name of ['products-admin', 'products-seed', 'products-seed-provider']) {
        template.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: `/aws/lambda/du-${stage}-${name}`, RetentionInDays: 30 });
      }
      // Story 2.6, E04-REQ-106: the property migrations triggers the one Update that sets shipping 500.
      template.hasResourceProperties('Custom::ProductsSeed', { seedVersion: 1, migrations: ['shipping-default-500', 'groups-outdoor-initial'], ServiceToken: Match.anyValue() });
    }
  });

  it('the bucket policy lets only CloudFront distributions of this account read data/shop/*, over TLS', () => {
    const policy = Object.values(api.findResources('AWS::S3::BucketPolicy'))[0].Properties.PolicyDocument.Statement as Array<Record<string, unknown>>;
    const read = policy.find((s) => s.Sid === 'CloudFrontReadShop')!;
    expect(read).toMatchObject({
      Effect: 'Allow',
      Action: 's3:GetObject',
      Principal: { Service: 'cloudfront.amazonaws.com' },
      Condition: { StringEquals: { 'AWS:SourceAccount': '386691060292' }, ArnLike: { 'AWS:SourceArn': 'arn:aws:cloudfront::386691060292:distribution/*' } },
    });
    expect(JSON.stringify(read.Resource)).toContain('/data/shop/*');
    expect(policy.some((s) => s.Effect === 'Deny' && JSON.stringify(s.Condition).includes('aws:SecureTransport'))).toBe(true);
  });

  it('AD-39: products-admin has the product keys and the shop prefix only; no Scan, no ORDER#, no BatchWrite', () => {
    const statements = roleStatements(api, 'du-test-products-admin');
    const actions = actionsOf(statements);
    expect(actions).toEqual(
      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:Query', 's3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:ListBucket'].sort(),
    );
    for (const forbidden of ['dynamodb:Scan', 'dynamodb:BatchWriteItem', 'dynamodb:*', 's3:*', 'ses:SendEmail']) expect(actions).not.toContain(forbidden);
    expect(statements.find((s) => s.Sid === 'ProductsTable')!.Condition).toEqual({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['PRODUCT', 'PRODUCTLOG#*', 'CATALOG', 'GROUP', 'GROUPLOG#*'] },
    });
    expect(JSON.stringify(statements)).not.toContain('ORDER#');
    expect(JSON.stringify(statements)).not.toContain('/index/');
    expect(JSON.stringify(statements.find((s) => s.Sid === 'ShopObjects')!.Resource)).toContain('/data/shop/*');
    expect(JSON.stringify(statements.find((s) => s.Sid === 'ShopImagesDelete')!.Resource)).toContain('/data/shop/img/*');
    expect(statements.find((s) => s.Sid === 'ShopImagesList')!.Condition).toEqual({ StringLike: { 's3:prefix': ['data/shop/img/*'] } });
  });

  it('Story 2.5, AD-36: the ShopBucket has exactly one CORS rule, POST only, from the origin of the stage', () => {
    for (const [template, site] of [[api, 'https://test.digitaluniverse.ch'], [prodApi, 'https://www.digitaluniverse.ch']] as const) {
      const buckets = Object.values(template.findResources('AWS::S3::Bucket'));
      expect(buckets).toHaveLength(1);
      expect(buckets[0].Properties.CorsConfiguration).toEqual({
        CorsRules: [{ AllowedMethods: ['POST'], AllowedOrigins: [site], AllowedHeaders: ['*'], MaxAge: 3000 }],
      });
    }
  });

  it('Story 2.5: presigned uploads need no new right: s3:PutObject on data/shop/* signs them, s3:GetObject reads their first bytes', () => {
    const statements = roleStatements(api, 'du-test-products-admin');
    expect([statements.find((s) => s.Sid === 'ShopObjects')!.Action].flat().sort()).toEqual(['s3:GetObject', 's3:PutObject']);
    expect(actionsOf(statements).filter((a) => a.startsWith('s3:'))).toEqual(['s3:DeleteObject', 's3:GetObject', 's3:ListBucket', 's3:PutObject']);
  });

  it('AD-39, Story 2.6: the seed writes products, log, revision and marker, lists products, puts shop objects; nothing else (the shipping migration needs no new action)', () => {
    const statements = roleStatements(api, 'du-test-products-seed');
    const actions = actionsOf(statements);
    expect(actions).toEqual(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:Query', 's3:PutObject'].sort());
    expect(statements.find((s) => s.Sid === 'SeedTable')!.Condition).toEqual({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['PRODUCT', 'PRODUCTLOG#*', 'CATALOG', 'GROUP', 'GROUPLOG#*', 'SEED'] },
    });
    expect(statements.find((s) => s.Sid === 'SeedListProducts')!.Condition).toEqual({ 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['PRODUCT', 'GROUP'] } });
  });

  it('orders-admin keeps its rights (no products, no bucket)', () => {
    const actions = actionsOf(roleStatements(api, 'du-test-orders-admin'));
    expect(actions).toEqual(['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:UpdateItem', 'ses:SendEmail'].sort());
  });

  it('AD-40: the seed bundle is the four products, hidden, with their PNG images', () => {
    for (const wwwRules of [false, true]) {
      const seed = loadSeedData({ wwwRules });
      expect(seed.seedVersion).toBe(1);
      expect(seed.products.map((p) => [p.slug, p.status]).sort()).toEqual([
        ['action-cam-hardcase', 'hidden'],
        ['ebike-chain-butler', 'hidden'],
        ['sup-board-lock', 'hidden'],
        ['windsurf-nose-guard', 'hidden'],
      ]);
      expect(seed.images.length).toBeGreaterThanOrEqual(4);
      // Story 2.6: seeded records carry the default shipping, so the migration never touches them.
      expect(seed.products.map((p) => p.shipping)).toEqual([500, 500, 500, 500]);
      expect(Buffer.from(seed.images[0].base64, 'base64').subarray(1, 4).toString()).toBe('PNG');
    }
  });
});

describe('Story 6.3: windsports-admin (AD-43, AD-44, E06-REQ-34 to E06-REQ-36)', () => {
  /** Logical id of the Lambda of a function name. */
  const functionId = (template: Template, name: string) => Object.keys(template.findResources('AWS::Lambda::Function', { Properties: { FunctionName: name } }))[0];

  it('Node 26 on arm64, 512 MB, 10 s, logs 30 days, table name from shared/src/windsports-events.ts', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      template.hasResourceProperties('AWS::Lambda::Function', {
        FunctionName: `du-${stage}-windsports-admin`,
        Runtime: 'nodejs26.x',
        Architectures: ['arm64'],
        MemorySize: 512,
        Timeout: 10,
        Environment: { Variables: { WINDSPORTS_TABLE: 'windsports-events' } },
      });
      template.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: `/aws/lambda/du-${stage}-windsports-admin`, RetentionInDays: 30 });
    }
  });

  it('E06-REQ-34/35: GET /api/admin/windsports with the JWT authorizer of the admin pool, integrated with windsports-admin', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      const route = Object.values(template.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: 'GET /api/admin/windsports' } }));
      expect(route).toHaveLength(1);
      expect(route[0].Properties.AuthorizationType).toBe('JWT');
      const authorizerId = Object.keys(template.findResources('AWS::ApiGatewayV2::Authorizer'))[0];
      expect(route[0].Properties.AuthorizerId).toEqual({ Ref: authorizerId });
      const integrationId = route[0].Properties.Target['Fn::Join'][1][1].Ref as string;
      const integration = template.toJSON().Resources[integrationId];
      expect(integration.Type).toBe('AWS::ApiGatewayV2::Integration');
      expect(JSON.stringify(integration.Properties.IntegrationUri)).toContain(functionId(template, `du-${stage}-windsports-admin`));
    }
  });

  it('E06-REQ-36: only dynamodb:Query and dynamodb:Scan on table/windsports-events; nothing on the orders table or the shop bucket', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      const statements = roleStatements(template, `du-${stage}-windsports-admin`);
      expect(actionsOf(statements)).toEqual(['dynamodb:Query', 'dynamodb:Scan']);
      expect(statements).toHaveLength(1);
      expect(statements[0].Sid).toBe('ReadWindsportsEvents');
      expect(statements[0].Resource).toBe('arn:aws:dynamodb:eu-central-1:386691060292:table/windsports-events');
      const text = JSON.stringify(statements);
      for (const forbidden of ['OrdersTable', `du-${stage}-orders`, 'ShopBucket', '/index/', 's3:', 'ses:', 'dynamodb:*']) expect(text).not.toContain(forbidden);
    }
  });

  it('AD-11, E06-REQ-33: the API stack creates no table windsports-events and imports nothing', () => {
    for (const template of [api, prodApi]) {
      const tables = Object.values(template.findResources('AWS::DynamoDB::Table')).map((t) => t.Properties.TableName);
      expect(tables).not.toContain('windsports-events');
      expect(JSON.stringify(template.toJSON())).not.toContain('Fn::ImportValue');
    }
  });

  it('orders-admin and products-admin keep their rights', () => {
    expect(actionsOf(roleStatements(api, 'du-test-orders-admin'))).toEqual(['dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:UpdateItem', 'ses:SendEmail'].sort());
    expect(actionsOf(roleStatements(api, 'du-test-products-admin'))).toEqual(
      ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:Query', 's3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:ListBucket'].sort(),
    );
    for (const name of ['du-test-orders-admin', 'du-test-products-admin']) expect(JSON.stringify(roleStatements(api, name))).not.toContain('windsports');
  });
});

describe('admin user pool (AD-21, E04-REQ-24/58)', () => {
  it('Lite, MFA ON with TOTP only, no self sign-up, deletion protection, retained', () => {
    for (const [template, stage] of [[api, 'test'], [prodApi, 'prod']] as const) {
      template.hasResource('AWS::Cognito::UserPool', {
        DeletionPolicy: 'Retain',
        UpdateReplacePolicy: 'Retain',
        Properties: Match.objectLike({
          UserPoolName: `du-${stage}-admin`,
          UserPoolTier: 'LITE',
          MfaConfiguration: 'ON',
          EnabledMfas: ['SOFTWARE_TOKEN_MFA'],
          AdminCreateUserConfig: Match.objectLike({ AllowAdminCreateUserOnly: true }),
          DeletionProtection: 'ACTIVE',
        }),
      });
    }
  });

  it('domain du-<stage>-admin-<account>', () => {
    api.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'du-test-admin-386691060292' });
    prodApi.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'du-prod-admin-386691060292' });
  });

  it('app client without secret: code flow, openid, callback and logout <siteUrl>/admin/', () => {
    for (const [template, site] of [[api, 'https://test.digitaluniverse.ch'], [prodApi, 'https://www.digitaluniverse.ch']] as const) {
      template.hasResourceProperties('AWS::Cognito::UserPoolClient', {
        GenerateSecret: false,
        AllowedOAuthFlowsUserPoolClient: true,
        AllowedOAuthFlows: ['code'],
        AllowedOAuthScopes: ['openid'],
        CallbackURLs: [`${site}/admin/`],
        LogoutURLs: [`${site}/admin/`],
        SupportedIdentityProviders: ['COGNITO'],
      });
      const client = Object.values(template.findResources('AWS::Cognito::UserPoolClient'))[0];
      expect(client.Properties.AllowedOAuthFlows).not.toContain('implicit');
      expect(client.Properties.ExplicitAuthFlows ?? []).not.toContain('ALLOW_USER_PASSWORD_AUTH');
    }
  });
});

describe('HTTP API', () => {
  it('POST /api/orders public; admin routes after contract.yaml plus the catch-all, each with the JWT authorizer', () => {
    expect([API_RATE_LIMIT, API_BURST_LIMIT]).toEqual([10, 20]);
    api.resourceCountIs('AWS::ApiGatewayV2::Route', 23);
    const publicRoute = Object.values(api.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: 'POST /api/orders' } }))[0];
    expect([undefined, 'NONE']).toContain(publicRoute.Properties.AuthorizationType);
    for (const routeKey of [
      'GET /api/admin/orders',
      'PATCH /api/admin/orders/{orderNumber}',
      'POST /api/admin/orders/{orderNumber}/status',
      'POST /api/admin/orders/{orderNumber}/mail',
      'ANY /api/admin/{proxy+}',
      // Story 2.4, E04-REQ-79: every product route behind the authorizer (401 from API Gateway without JWT).
      'GET /api/admin/products',
      'GET /api/admin/products/{slug}',
      'PUT /api/admin/products/{slug}',
      'DELETE /api/admin/products/{slug}',
      'GET /api/admin/products/{slug}/history',
      'PUT /api/admin/catalog/order',
      'POST /api/admin/catalog/publish',
      // Story 2.5, E04-REQ-83 «Hochladen nur mit Login»: create and image upload behind the authorizer as well.
      'POST /api/admin/products',
      'POST /api/admin/products/{slug}/images',
      // Artikelgruppen: same function, same authorizer, no new resource type.
      'GET /api/admin/groups',
      'POST /api/admin/groups',
      'GET /api/admin/groups/{slug}',
      'PUT /api/admin/groups/{slug}',
      'DELETE /api/admin/groups/{slug}',
      'GET /api/admin/groups/{slug}/history',
      'POST /api/admin/groups/{slug}/image',
      // Story 6.3, E06-REQ-34/35: the Windsports report.
      'GET /api/admin/windsports',
    ]) {
      api.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: routeKey, AuthorizationType: 'JWT', AuthorizerId: Match.anyValue() });
    }
  });

  it('E04-REQ-25: the JWT authorizer checks issuer (user pool) and audience (client id)', () => {
    api.resourceCountIs('AWS::ApiGatewayV2::Authorizer', 1);
    const authorizer = Object.values(api.findResources('AWS::ApiGatewayV2::Authorizer'))[0].Properties;
    expect(authorizer.AuthorizerType).toBe('JWT');
    expect(authorizer.IdentitySource).toEqual(['$request.header.Authorization']);
    expect(JSON.stringify(authorizer.JwtConfiguration.Issuer)).toContain('cognito-idp.');
    expect(JSON.stringify(authorizer.JwtConfiguration.Issuer)).toContain('AdminUserPool');
    expect(JSON.stringify(authorizer.JwtConfiguration.Audience)).toContain('AdminUserPoolAdminClient');
  });

  it('$default stage with throttling 10/20 (AD-16)', () => {
    api.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      StageName: '$default',
      AutoDeploy: true,
      DefaultRouteSettings: { ThrottlingRateLimit: 10, ThrottlingBurstLimit: 20 },
    });
  });

  it('du-<stage>-api depends on nothing outside its stage, never on du-shared', () => {
    const names = (s: Stack) => s.dependencies.map((d) => d.stackName);
    expect(names(stacks.testApi.stack)).toEqual([]);
    expect(names(stacks.prodApi.stack)).toEqual([]);
    expect(JSON.stringify(api.toJSON())).not.toContain('du-shared');
  });
});

describe('CloudFront /api/* (du-<stage>-web)', () => {
  it('forwards /api/* uncached over HTTPS with all viewer headers except Host', () => {
    for (const template of [web, prodWeb]) template.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CacheBehaviors: Match.arrayWith([
          Match.objectLike({
            PathPattern: '/api/*',
            ViewerProtocolPolicy: 'https-only',
            AllowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'POST', 'DELETE'],
            CachePolicyId: '4135ea2d-6df8-44a3-9df3-4b5a84be39ad',
            OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
          }),
        ]),
      }),
    });
    const origins = web.toJSON().Resources;
    expect(JSON.stringify(origins)).toContain('du-test-api');
    expect(JSON.stringify(origins)).not.toContain('du-prod-api');
  });

  it('E04-REQ-37: www routes /api/admin/* and /api/* to du-prod-api, the admin behavior first', () => {
    for (const [template, stage, other] of [[web, 'test', 'prod'], [prodWeb, 'prod', 'test']] as const) {
      const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0];
      const patterns = distribution.Properties.DistributionConfig.CacheBehaviors.map((b: { PathPattern: string }) => b.PathPattern);
      expect(patterns.indexOf('/api/admin/*')).toBeGreaterThanOrEqual(0);
      expect(patterns.indexOf('/api/admin/*')).toBeLessThan(patterns.indexOf('/api/*'));
      expect(JSON.stringify(template.toJSON())).toContain(`du-${stage}-api`);
      expect(JSON.stringify(template.toJSON())).not.toContain(`du-${other}-api`);
    }
  });

  it('AD-21: /api/admin/* keeps Authorization in the cache key (TTL 0/0/1 s) and forwards all viewer headers but Host', () => {
    for (const [template, stage] of [[web, 'test'], [prodWeb, 'prod']] as const) {
      template.hasResourceProperties('AWS::CloudFront::CachePolicy', {
        CachePolicyConfig: Match.objectLike({
          Name: `du-${stage}-admin-api`,
          DefaultTTL: 0,
          MinTTL: 0,
          MaxTTL: 1,
          ParametersInCacheKeyAndForwardedToOrigin: Match.objectLike({
            HeadersConfig: { HeaderBehavior: 'whitelist', Headers: ['Authorization'] },
            QueryStringsConfig: { QueryStringBehavior: 'none' },
            CookiesConfig: { CookieBehavior: 'none' },
          }),
        }),
      });
      const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0];
      const admin = distribution.Properties.DistributionConfig.CacheBehaviors.find((b: { PathPattern: string }) => b.PathPattern === '/api/admin/*');
      expect(admin).toMatchObject({
        ViewerProtocolPolicy: 'https-only',
        AllowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'POST', 'DELETE'],
        OriginRequestPolicyId: 'b689b0a8-53d0-40ab-baf2-68738e2966ac',
      });
      expect(admin.FunctionAssociations).toBeUndefined();
    }
  });

  it('AD-21: writes admin/config.json with region, user pool, client and login domain of the stage', () => {
    for (const [template, stage] of [[web, 'test'], [prodWeb, 'prod']] as const) {
      const deployment = Object.values(template.findResources('Custom::CDKBucketDeployment'))[0].Properties;
      // Two sources: the site build and the generated config, its values filled in at deploy time.
      expect(deployment.SourceObjectKeys).toHaveLength(2);
      const markers = JSON.stringify(deployment.SourceMarkers[1]);
      for (const output of ['AdminUserPool', 'AdminUserPoolAdminClient', 'AdminUserPoolAdminDomain']) expect(markers).toContain(output);
      expect(markers).toContain(`"StackName":"du-${stage}-api"`);
      const asset = join(outdir, `asset.${deployment.SourceObjectKeys[1].replace(/\.zip$/, '')}`, 'admin', 'config.json');
      const config = JSON.parse(readFileSync(asset, 'utf8'));
      expect(Object.keys(config).sort()).toEqual(['authDomain', 'clientId', 'region', 'userPoolId']);
      expect(config.region).toBe('eu-central-1');
      expect(config.authDomain).toMatch(/^https:\/\/<<marker:0xbaba:\d>>\.auth\.eu-central-1\.amazoncognito\.com$/);
    }
    expect(stacks.prodApi.stack.stackName).toBe('du-prod-api');
  });
});

describe('CloudFront /data/shop/* (Story 2.4, AD-34)', () => {
  it('E04-REQ-66: routes /data/shop/* to the shop bucket of the stage with OAC, before /data/*, without the language function', () => {
    for (const [template, stage, other] of [[web, 'test', 'prod'], [prodWeb, 'prod', 'test']] as const) {
      const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0].Properties.DistributionConfig;
      const patterns = distribution.CacheBehaviors.map((b: { PathPattern: string }) => b.PathPattern);
      expect(patterns.indexOf('/data/shop/*')).toBeGreaterThanOrEqual(0);
      expect(patterns.indexOf('/data/shop/*')).toBeLessThan(patterns.indexOf('/data/*'));
      const shop = distribution.CacheBehaviors.find((b: { PathPattern: string }) => b.PathPattern === '/data/shop/*');
      expect(shop).toMatchObject({ ViewerProtocolPolicy: 'redirect-to-https', CachePolicyId: '658327ea-f89d-4fab-a63d-7e88639e58f6' });
      expect(shop.FunctionAssociations).toBeUndefined();
      const origin = distribution.Origins.find((o: { Id: string }) => o.Id === shop.TargetOriginId);
      expect(origin.OriginAccessControlId).toBeDefined();
      expect(JSON.stringify(origin.DomainName)).toContain(`du-${stage}-api`);
      expect(JSON.stringify(origin.DomainName)).not.toContain(`du-${other}-api`);
    }
  });
});

describe('SES identity (du-shared)', () => {
  it('digitaluniverse.ch with Easy DKIM 2048, no MAIL FROM domain, DKIM records as outputs', () => {
    shared.hasResourceProperties('AWS::SES::EmailIdentity', {
      EmailIdentity: 'digitaluniverse.ch',
      DkimSigningAttributes: { NextSigningKeyLength: 'RSA_2048_BIT' },
      MailFromAttributes: Match.absent(),
    });
    const outputs = Object.keys(shared.toJSON().Outputs ?? {});
    for (const i of [1, 2, 3]) {
      expect(outputs).toContain(`DkimRecord${i}Name`);
      expect(outputs).toContain(`DkimRecord${i}Value`);
    }
  });
});
