// CDK assertions: access logs, budget, OIDC trust, function association, names and tags.
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildDuApp } from '../lib/du-app.ts';
import { ACCESS_LOG_RETENTION_DAYS } from '../lib/web-stage.ts';

let app: App;
let stacks: ReturnType<typeof buildDuApp>;
let shared: Template;
let cert: Template;
let web: Template;

beforeAll(() => {
  const siteDir = mkdtempSync(join(tmpdir(), 'du-site-'));
  writeFileSync(join(siteDir, '404.html'), '<!doctype html>');
  // Same feature flags and qualifier as `cdk synth` (cdk.json).
  const cdkJson = JSON.parse(readFileSync(fileURLToPath(new URL('../cdk.json', import.meta.url)), 'utf8'));
  app = new App({ context: cdkJson.context });
  stacks = buildDuApp(app, { siteDir });
  shared = Template.fromStack(stacks.shared);
  cert = Template.fromStack(stacks.test.certStack);
  web = Template.fromStack(stacks.test.webStack);
});

describe('stack layout (AD-1, AD-11)', () => {
  it('only du-* stacks, in eu-central-1 except the certificate', () => {
    const all = app.node.findAll().filter((c): c is Stack => Stack.isStack(c));
    expect(all.map((s) => s.stackName).sort()).toEqual(['du-shared', 'du-test-cert', 'du-test-web']);
    for (const s of all) {
      expect(s.account).toBe('386691060292');
      expect(s.region).toBe(s.stackName === 'du-test-cert' ? 'us-east-1' : 'eu-central-1');
    }
  });

  it('every stack and taggable resource carries project=digitaluniverse', () => {
    for (const stack of [stacks.shared, stacks.test.certStack, stacks.test.webStack]) {
      expect(stack.tags.tagValues()).toMatchObject({ project: 'digitaluniverse' });
    }
    for (const template of [web, cert, shared]) {
      for (const type of ['AWS::S3::Bucket', 'AWS::CloudFront::Distribution', 'AWS::CloudFront::Function', 'AWS::IAM::Role', 'AWS::IAM::OIDCProvider', 'AWS::Lambda::Function', 'AWS::CertificateManager::Certificate']) {
        for (const resource of Object.values(template.findResources(type))) {
          expect(resource.Properties.Tags).toEqual(expect.arrayContaining([{ Key: 'project', Value: 'digitaluniverse' }]));
        }
      }
    }
  });

  it('E01-REQ-16 budget is tagged too', () => {
    shared.hasResourceProperties('AWS::Budgets::Budget', {
      ResourceTags: [{ Key: 'project', Value: 'digitaluniverse' }],
    });
  });

  it('uses the du bootstrap qualifier', () => {
    const assembly = app.synth();
    const artifact = assembly.getStackByName('du-test-web');
    expect(artifact.assumeRoleArn).toContain('cdk-du-deploy-role');
  });
});

describe('du-test-cert', () => {
  it('requests a DNS-validated wildcard certificate (*.digitaluniverse.ch) without hosted zone', () => {
    cert.hasResourceProperties('AWS::CertificateManager::Certificate', {
      DomainName: '*.digitaluniverse.ch',
      ValidationMethod: 'DNS',
      DomainValidationOptions: Match.absent(),
    });
  });
});

describe('du-test-web', () => {
  it('site bucket is private and served via OAC', () => {
    web.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
    });
    web.resourceCountIs('AWS::CloudFront::OriginAccessControl', 1);
  });

  it('E01-REQ-15: access logs go to a log bucket that keeps them 395 days', () => {
    expect(ACCESS_LOG_RETENTION_DAYS).toBe(395);
    const logBucketId = stacks.test.webStack.getLogicalId(stacks.test.logBucket.node.defaultChild as never);
    web.hasResource('AWS::S3::Bucket', {
      Properties: Match.objectLike({
        LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 395, Status: 'Enabled' })] },
        OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerPreferred' }] },
      }),
    });
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Logging: { Bucket: { 'Fn::GetAtt': [logBucketId, 'RegionalDomainName'] }, IncludeCookies: false, Prefix: 'cloudfront/' },
      }),
    });
  });

  it('AD-3: language function runs on viewer-request with cloudfront-js-2.0', () => {
    web.hasResourceProperties('AWS::CloudFront::Function', {
      Name: 'du-test-lang-redirect',
      FunctionConfig: Match.objectLike({ Runtime: 'cloudfront-js-2.0' }),
      FunctionCode: Match.stringLikeRegexp('function handler\\(event\\)'),
    });
    const fnId = Object.keys(web.findResources('AWS::CloudFront::Function'))[0];
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        Aliases: ['test.digitaluniverse.ch'],
        DefaultCacheBehavior: Match.objectLike({
          ViewerProtocolPolicy: 'redirect-to-https',
          FunctionAssociations: [{ EventType: 'viewer-request', FunctionARN: { 'Fn::GetAtt': [fnId, 'FunctionARN'] } }],
        }),
      }),
    });
  });

  it('E01-REQ-06: 403 and 404 become /404.html with status 404', () => {
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        CustomErrorResponses: [
          Match.objectLike({ ErrorCode: 403, ResponseCode: 404, ResponsePagePath: '/404.html' }),
          Match.objectLike({ ErrorCode: 404, ResponseCode: 404, ResponsePagePath: '/404.html' }),
        ],
      }),
    });
  });

  it('uses the certificate from us-east-1', () => {
    web.hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({
        ViewerCertificate: Match.objectLike({
          AcmCertificateArn: Match.objectLike({
            'Fn::GetStackOutput': Match.objectLike({ StackName: 'du-test-cert', Region: 'us-east-1' }),
          }),
          SslSupportMethod: 'sni-only',
        }),
      }),
    });
  });

  it('deploys the site and invalidates the cache', () => {
    web.hasResourceProperties('Custom::CDKBucketDeployment', {
      DistributionPaths: ['/*'],
      DistributionId: Match.anyValue(),
    });
  });

  it('no Route 53 and no WAF', () => {
    for (const template of [web, cert, shared]) {
      expect(Object.keys(template.findResources('AWS::Route53::RecordSet'))).toHaveLength(0);
      expect(Object.keys(template.findResources('AWS::Route53::HostedZone'))).toHaveLength(0);
      expect(Object.keys(template.findResources('AWS::WAFv2::WebACL'))).toHaveLength(0);
    }
  });
});

describe('du-shared', () => {
  it('E01-REQ-16: budget USD 5 per month with e-mail to info@digitaluniverse.ch', () => {
    shared.hasResourceProperties('AWS::Budgets::Budget', {
      Budget: Match.objectLike({ BudgetType: 'COST', TimeUnit: 'MONTHLY', BudgetLimit: { Amount: 5, Unit: 'USD' } }),
      NotificationsWithSubscribers: Match.arrayWith([
        {
          Notification: Match.objectLike({ NotificationType: 'ACTUAL', Threshold: 100 }),
          Subscribers: [{ SubscriptionType: 'EMAIL', Address: 'info@digitaluniverse.ch' }],
        },
      ]),
    });
  });

  it('E01-REQ-17: GitHub OIDC provider for sts.amazonaws.com', () => {
    shared.hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIdList: ['sts.amazonaws.com'],
    });
  });

  it('E01-REQ-17: deploy role trusts only main of the repository', () => {
    shared.hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'du-github-deploy',
      AssumeRolePolicyDocument: {
        Statement: [
          {
            Action: 'sts:AssumeRoleWithWebIdentity',
            Effect: 'Allow',
            Principal: { Federated: Match.anyValue() },
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub': 'repo:PositiveI@39872538/Digitaluniverse_application@1510179680:ref:refs/heads/main',
              },
            },
          },
        ],
        Version: '2012-10-17',
      },
    });
  });

  it('E01-REQ-17: deploy role may only assume the cdk-du-* roles', () => {
    const policies = Object.values(shared.findResources('AWS::IAM::Policy'));
    expect(policies).toHaveLength(1);
    expect(policies[0].Properties.PolicyDocument.Statement).toEqual([
      {
        Sid: 'AssumeProjectCdkRoles',
        Action: 'sts:AssumeRole',
        Effect: 'Allow',
        Resource: 'arn:aws:iam::386691060292:role/cdk-du-*',
      },
    ]);
    expect(Object.values(shared.findResources('AWS::IAM::Role'))[0].Properties.ManagedPolicyArns).toBeUndefined();
  });
});

describe('bootstrap template (E01-REQ-17)', () => {
  const template = parse(
    readFileSync(fileURLToPath(new URL('../bootstrap/bootstrap-template.yaml', import.meta.url)), 'utf8'),
  );
  const statements: Array<{ Sid?: string; Action: string | string[]; Resource: unknown }> =
    template.Resources.DeploymentActionRole.Properties.Policies[0].PolicyDocument.Statement;
  const duStacks = [{ 'Fn::Sub': 'arn:${AWS::Partition}:cloudformation:${AWS::Region}:${AWS::AccountId}:stack/du-*/*' }];

  it('defaults to qualifier du', () => {
    expect(template.Parameters.Qualifier.Default).toBe('du');
  });

  it('limits every CloudFormation write action of the deploy role to du-* stacks', () => {
    const cfn = statements.filter((s) => [s.Action].flat().some((a) => a.startsWith('cloudformation:')));
    expect(cfn.map((s) => s.Sid).sort()).toEqual(['CliPermissions', 'DeployPermissions']);
    for (const s of cfn) expect(s.Resource).toEqual(duStacks);
  });
});
