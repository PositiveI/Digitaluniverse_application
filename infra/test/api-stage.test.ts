// E04 Story 2.2/2.3: du-<stage>-api (AD-16, AD-17, AD-18, AD-21, E04-REQ-24/25/34/37/58/61): table, Lambdas
// orders-public and orders-admin with least privilege, HTTP API with throttling and JWT authorizer, admin
// user pool, CloudFront /api/admin/* and /api/* plus admin/config.json in du-<stage>-web, SES identity in du-shared.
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

  it('AD-17: may only get, put and update items with IDEMP#, COUNTER# and ORDER# keys, and send from the domain', () => {
    const statements = roleStatements(api, 'du-test-orders-public');
    const actions = actionsOf(statements);
    expect(actions).toEqual(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'ses:SendEmail'].sort());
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

  it('bundles the catalogue, the mail templates and the QR from content/', () => {
    const data = loadApiData();
    expect(data.catalog.map((p) => p.slug).sort()).toEqual(['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']);
    expect(Object.keys(data.templates).sort()).toEqual(
      ['cancelled', 'ordered', 'paid', 'production', 'shipped'].flatMap((n) => [`${n}.de`, `${n}.en`]).concat('operator-new-order.de').sort(),
    );
    expect(Buffer.from(data.twintQrPngBase64, 'base64').subarray(1, 4).toString()).toBe('PNG');
    const file = writeApiDataModule(data, mkdtempSync(join(tmpdir(), 'du-api-data-')));
    expect(readFileSync(file, 'utf8')).toMatch(/^export const __DU_API_DATA__ = "/m);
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
    api.resourceCountIs('AWS::ApiGatewayV2::Route', 6);
    const publicRoute = Object.values(api.findResources('AWS::ApiGatewayV2::Route', { Properties: { RouteKey: 'POST /api/orders' } }))[0];
    expect([undefined, 'NONE']).toContain(publicRoute.Properties.AuthorizationType);
    for (const routeKey of [
      'GET /api/admin/orders',
      'PATCH /api/admin/orders/{orderNumber}',
      'POST /api/admin/orders/{orderNumber}/status',
      'POST /api/admin/orders/{orderNumber}/mail',
      'ANY /api/admin/{proxy+}',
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
