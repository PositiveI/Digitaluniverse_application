// CDK assertions for the stack windsports-backend (E06, Story 6.1; AD-42): E06-REQ-10 to E06-REQ-14.
import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { WINDSPORTS_EVENTS_TABLE } from '../../shared/src/windsports-events.ts';
import { buildDuApp, WINDSPORTS_RAW } from '../lib/du-app.ts';
import { INGEST_ROLE_NAME, type WindsportsBackendStack } from '../lib/windsports-backend.ts';

const RAW_OBJECT_ARN = `arn:aws:s3:::${WINDSPORTS_RAW.bucketName}/${WINDSPORTS_RAW.key}`;
const SOURCE_ARN = 'arn:aws:execute-api:eu-central-1:386691060292:togqfji5fj/windsports/POST/statistic';

let app: App;
let stack: WindsportsBackendStack;
let template: Template;
let resources: Record<string, { Type: string; Properties?: Record<string, unknown>; DeletionPolicy?: string; UpdateReplacePolicy?: string }>;

beforeAll(() => {
  const siteDir = mkdtempSync(join(tmpdir(), 'du-site-'));
  writeFileSync(join(siteDir, '404.html'), '<!doctype html>');
  const cdkJson = JSON.parse(readFileSync(fileURLToPath(new URL('../cdk.json', import.meta.url)), 'utf8'));
  app = new App({ context: cdkJson.context });
  stack = buildDuApp(app, { siteDir }).windsports;
  template = Template.fromStack(stack);
  resources = template.toJSON().Resources;
});

/** All string leaves of a value with their path. */
function strings(value: unknown, path = ''): Array<{ path: string; value: string }> {
  if (typeof value === 'string') return [{ path, value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, `${path}.${k}`));
  return [];
}

const idOf = (construct: { node: { defaultChild?: unknown } }) => stack.getLogicalId(construct.node.defaultChild as never);

describe('stack windsports-backend (E06-REQ-10, AD-11)', () => {
  it('own stack in eu-central-1 with the du bootstrap qualifier', () => {
    expect(stack.stackName).toBe('windsports-backend');
    expect(Stack.of(stack).region).toBe('eu-central-1');
    expect(stack.account).toBe('386691060292');
    expect(app.synth().getStackByName('windsports-backend').assumeRoleArn).toContain('cdk-du-deploy-role');
  });

  it('names: table, Lambda, role and log group start with windsports-', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', { TableName: 'windsports-events' });
    template.hasResourceProperties('AWS::Lambda::Function', { FunctionName: 'windsports-ingest' });
    template.hasResourceProperties('AWS::IAM::Role', { RoleName: 'windsports-ingest-role' });
    template.hasResourceProperties('AWS::Logs::LogGroup', { LogGroupName: '/aws/lambda/windsports-ingest' });
    expect(WINDSPORTS_EVENTS_TABLE).toBe('windsports-events');
    expect(INGEST_ROLE_NAME).toBe('windsports-ingest-role');
    for (const [id, r] of Object.entries(resources)) {
      for (const key of ['TableName', 'FunctionName', 'RoleName', 'LogGroupName']) {
        const name = r.Properties?.[key];
        if (typeof name === 'string') expect(name.replace('/aws/lambda/', ''), `${id}.${key}`).toMatch(/^windsports-/);
      }
    }
    expect(Object.values(resources).map((r) => r.Type).sort()).toEqual(
      ['AWS::DynamoDB::Table', 'AWS::IAM::Policy', 'AWS::IAM::Role', 'AWS::Lambda::Function', 'AWS::Lambda::Permission', 'AWS::Logs::LogGroup'].sort(),
    );
  });

  it('stack and every taggable resource carry project=windsports and never project=digitaluniverse', () => {
    expect(stack.tags.tagValues()).toEqual({ project: 'windsports' });
    for (const type of ['AWS::DynamoDB::Table', 'AWS::Lambda::Function', 'AWS::IAM::Role', 'AWS::Logs::LogGroup']) {
      for (const resource of Object.values(template.findResources(type))) {
        const tags = resource.Properties.Tags as Array<{ Key: string; Value: string }>;
        expect(tags.filter((t) => t.Key === 'project'), type).toEqual([{ Key: 'project', Value: 'windsports' }]);
      }
    }
    expect(JSON.stringify(template.toJSON())).not.toContain('digitaluniverse');
  });

  it('the du- stacks keep project=digitaluniverse', () => {
    const stacks = app.node.findAll().filter((c): c is Stack => Stack.isStack(c) && c !== stack);
    expect(stacks.length).toBe(7);
    for (const s of stacks) expect(s.tags.tagValues()).toEqual({ project: 'digitaluniverse' });
  });
});

describe('table windsports-events (E06-REQ-11, E06-REQ-12)', () => {
  it('key id (S), on demand, PITR, deletion protection', () => {
    template.resourceCountIs('AWS::DynamoDB::Table', 1);
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      KeySchema: [{ AttributeName: 'id', KeyType: 'HASH' }],
      AttributeDefinitions: [{ AttributeName: 'id', AttributeType: 'S' }],
      BillingMode: 'PAY_PER_REQUEST',
      PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
      DeletionProtectionEnabled: true,
      GlobalSecondaryIndexes: Match.absent(),
      TimeToLiveSpecification: Match.absent(),
    });
  });

  it('kept when the stack is deleted or the table would be replaced', () => {
    template.hasResource('AWS::DynamoDB::Table', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain' });
  });
});

describe('Lambda windsports-ingest', () => {
  it('nodejs26.x, 512 MB, 25 s, own role and log group, CSV writing on', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: 'windsports-ingest',
      Runtime: 'nodejs26.x',
      Handler: 'index.handler',
      MemorySize: 512,
      Timeout: 25,
      Role: { 'Fn::GetAtt': [idOf(stack.role), 'Arn'] },
      LoggingConfig: Match.objectLike({ LogGroup: { Ref: idOf(stack.logGroup) } }),
      Environment: {
        Variables: {
          TABLE_NAME: { Ref: idOf(stack.table) },
          CSV_ENABLED: 'true',
          CSV_BUCKET: WINDSPORTS_RAW.bucketName,
          CSV_KEY: 'daten.csv',
        },
      },
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', { RetentionInDays: 30 });
  });

  it('E06-REQ-13/14: role = basic execution + PutItem on the table + Get/Put on daten.csv, nothing else', () => {
    const roleId = idOf(stack.role);
    template.hasResourceProperties('AWS::IAM::Role', {
      ManagedPolicyArns: [{ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::aws:policy/service-role/AWSLambdaBasicExecutionRole']] }],
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: [{ Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' } }],
      }),
    });
    const policies = Object.values(template.findResources('AWS::IAM::Policy'));
    expect(policies).toHaveLength(1);
    expect(policies[0].Properties.Roles).toEqual([{ Ref: roleId }]);
    expect(policies[0].Properties.PolicyDocument.Statement).toEqual([
      { Sid: 'PutWindsportsEvents', Action: 'dynamodb:PutItem', Effect: 'Allow', Resource: { 'Fn::GetAtt': [idOf(stack.table), 'Arn'] } },
      { Sid: 'AppendWindsportsCsv', Action: ['s3:GetObject', 's3:PutObject'], Effect: 'Allow', Resource: RAW_OBJECT_ARN },
    ]);
  });

  it('E06-REQ-13: only POST /statistic of togqfji5fj on the stage windsports may invoke it', () => {
    template.resourceCountIs('AWS::Lambda::Permission', 1);
    template.hasResourceProperties('AWS::Lambda::Permission', {
      Action: 'lambda:InvokeFunction',
      FunctionName: { 'Fn::GetAtt': [idOf(stack.function), 'Arn'] },
      Principal: 'apigateway.amazonaws.com',
      SourceArn: SOURCE_ARN,
      SourceAccount: '386691060292',
    });
  });

  it('the app bucket appears only as CSV_BUCKET and in the daten.csv ARN; nothing manages it', () => {
    const fnId = idOf(stack.function);
    for (const [id, resource] of Object.entries(resources)) {
      for (const leaf of strings(resource.Properties ?? {})) {
        // The tag value project=windsports happens to equal the bucket name; tags are checked above.
        if (leaf.value === WINDSPORTS_RAW.bucketName && !leaf.path.startsWith(".Tags[")) {
          expect(`${id}${leaf.path}`).toBe(`${fnId}.Environment.Variables.CSV_BUCKET`);
        }
        if (leaf.value.includes(`:::${WINDSPORTS_RAW.bucketName}`)) expect(leaf.value).toBe(RAW_OBJECT_ARN);
      }
    }
  });
});
