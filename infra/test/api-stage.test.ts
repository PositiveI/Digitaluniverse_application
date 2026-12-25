// E04 Story 2.2: du-<stage>-api (AD-16, AD-17, AD-18, E04-REQ-34/61): table, Lambda orders-public with
// least privilege, HTTP API with throttling, CloudFront /api/* in du-<stage>-web, SES identity in du-shared.
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadApiData, writeApiDataModule } from '../lib/api-data.ts';
import { API_BURST_LIMIT, API_RATE_LIMIT } from '../lib/api-stage.ts';
import { buildDuApp } from '../lib/du-app.ts';

let stacks: ReturnType<typeof buildDuApp>;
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

  it('AD-17: may only get, put and update items with IDEMP#, COUNTER# and ORDER# keys, and send from the domain', () => {
    const policies = Object.values(api.findResources('AWS::IAM::Policy'));
    const statements = policies.flatMap((p) => p.Properties.PolicyDocument.Statement);
    const actions = statements.flatMap((s: { Action: string | string[] }) => [s.Action].flat());
    expect(actions.sort()).toEqual(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'ses:SendEmail'].sort());
    for (const forbidden of ['dynamodb:Query', 'dynamodb:Scan', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem', 'dynamodb:*', 'ses:*']) {
      expect(actions).not.toContain(forbidden);
    }
    const dynamo = statements.find((s: { Sid?: string }) => s.Sid === 'OrdersTableCreateOnly');
    expect(dynamo.Condition).toEqual({
      'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ['IDEMP#*', 'COUNTER#*', 'ORDER#*'] },
    });
    const ses = statements.find((s: { Sid?: string }) => s.Sid === 'SendFromDomainIdentity');
    expect(JSON.stringify(ses.Resource)).toContain(':identity/digitaluniverse.ch');
  });

  it('bundles the catalogue, the mail templates and the QR from content/', () => {
    const data = loadApiData();
    expect(data.catalog.map((p) => p.slug).sort()).toEqual(['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']);
    expect(Object.keys(data.templates).sort()).toEqual(['operator-new-order.de', 'ordered.de', 'ordered.en']);
    expect(Buffer.from(data.twintQrPngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG');
    const file = writeApiDataModule(data, mkdtempSync(join(tmpdir(), 'du-api-data-')));
    expect(readFileSync(file, 'utf8')).toMatch(/^export const __DU_API_DATA__ = "/m);
  });

  it('loadApiData refuses a missing QR image', () => {
    const empty = mkdtempSync(join(tmpdir(), 'du-content-'));
    expect(() => loadApiData(empty)).toThrow();
  });
});

describe('HTTP API', () => {
  it('POST /api/orders only, $default stage with throttling 10/20 (AD-16)', () => {
    expect([API_RATE_LIMIT, API_BURST_LIMIT]).toEqual([10, 20]);
    api.resourceCountIs('AWS::ApiGatewayV2::Route', 1);
    api.hasResourceProperties('AWS::ApiGatewayV2::Route', { RouteKey: 'POST /api/orders' });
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
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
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

  it('AD-23: www has no /api/* route until the shop goes live (Story 2.3)', () => {
    const distribution = Object.values(prodWeb.findResources('AWS::CloudFront::Distribution'))[0];
    const patterns = (distribution.Properties.DistributionConfig.CacheBehaviors ?? []).map((b: { PathPattern: string }) => b.PathPattern);
    expect(patterns).not.toContain('/api/*');
    expect(JSON.stringify(prodWeb.toJSON())).not.toContain('du-prod-api');
    expect(stacks.prodApi.stack.stackName).toBe('du-prod-api');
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
