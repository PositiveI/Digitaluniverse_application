// E04-REQ-38: the CloudFormation execution role of the bootstrap template is limited to what the du-* stacks need.
// E06-REQ-16 (Story 6.1): plus the stack windsports-backend, i.e. names windsports-* in the CloudFormation, Lambda,
// Logs, DynamoDB and IAM role statements, without any new action or service.
import { App } from 'aws-cdk-lib';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildDuApp } from '../lib/du-app.ts';

interface Statement {
  Sid: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, unknown>>;
}

const template = parse(
  readFileSync(fileURLToPath(new URL('../bootstrap/bootstrap-template.yaml', import.meta.url)), 'utf8'),
);
const policy = template.Resources.CloudFormationExecutionPolicy;
const policy2 = template.Resources.CloudFormationExecutionPolicy2;
const policies = [policy, policy2];
const statements: Statement[] = policies.flatMap((p) => p.Properties.PolicyDocument.Statement);
const actions = (s: Statement) => [s.Action].flat();
const resources = (s: Statement) => JSON.stringify([s.Resource].flat());
const allActions = statements.flatMap(actions);

/** CloudFormation namespace (AWS::<Namespace>::X) → IAM service prefix. */
const SERVICE_PREFIX: Record<string, string> = {
  ApiGatewayV2: 'apigateway',
  Budgets: 'budgets',
  CertificateManager: 'acm',
  CloudFront: 'cloudfront',
  CloudWatch: 'cloudwatch',
  Cognito: 'cognito-idp',
  DynamoDB: 'dynamodb',
  IAM: 'iam',
  Lambda: 'lambda',
  Logs: 'logs',
  S3: 's3',
  SES: 'ses',
  SNS: 'sns',
  SSM: 'ssm',
  Scheduler: 'scheduler',
};

/** Managed policies the stacks may attach (AttachRolePolicy condition). */
const ALLOWED_MANAGED_POLICIES = ['service-role/AWSLambdaBasicExecutionRole'];

let resourceTypes: Set<string>;
let managedPolicyArns: string[];

beforeAll(() => {
  const siteDir = mkdtempSync(join(tmpdir(), 'du-site-'));
  writeFileSync(join(siteDir, '404.html'), '<!doctype html>');
  const cdkJson = JSON.parse(readFileSync(fileURLToPath(new URL('../cdk.json', import.meta.url)), 'utf8'));
  const app = new App({ context: cdkJson.context, outdir: mkdtempSync(join(tmpdir(), 'du-cdk-out-')) });
  buildDuApp(app, { siteDir });
  const assembly = app.synth();
  resourceTypes = new Set();
  managedPolicyArns = [];
  for (const stack of assembly.stacks) {
    for (const resource of Object.values<{ Type: string; Properties?: Record<string, unknown> }>(
      stack.template.Resources ?? {},
    )) {
      resourceTypes.add(resource.Type);
      if (resource.Type === 'AWS::IAM::Role') {
        for (const arn of (resource.Properties?.ManagedPolicyArns as unknown[] | undefined) ?? []) {
          managedPolicyArns.push(JSON.stringify(arn));
        }
      }
    }
  }
});

describe('CloudFormation execution policy (E04-REQ-38)', () => {
  it('is a managed policy named du-cdk-cfn-exec-<region>', () => {
    expect(policy.Type).toBe('AWS::IAM::ManagedPolicy');
    expect(policy.Properties.ManagedPolicyName).toEqual({ 'Fn::Sub': 'du-cdk-cfn-exec-${AWS::Region}' });
    expect(policy2.Type).toBe('AWS::IAM::ManagedPolicy');
    expect(policy2.Properties.ManagedPolicyName).toEqual({ 'Fn::Sub': 'du-cdk-cfn-exec-2-${AWS::Region}' });
  });

  it('keeps each managed policy under the IAM limit of 6144 characters', () => {
    // Size as IAM counts it: JSON without whitespace, Fn::Sub placeholders replaced by real values.
    const render = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(render);
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o['Fn::Sub'] === 'string') {
          return o['Fn::Sub']
            .replaceAll('${AWS::Partition}', 'aws')
            .replaceAll('${AWS::Region}', 'eu-central-1')
            .replaceAll('${AWS::AccountId}', '386691060292')
            .replaceAll('${Qualifier}', 'du');
        }
        return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, render(x)]));
      }
      return v;
    };
    for (const p of policies) {
      const size = JSON.stringify(render(p.Properties.PolicyDocument)).length;
      expect(size, p.Properties.ManagedPolicyName['Fn::Sub']).toBeLessThan(5800);
    }
  });

  it('Story 2.5, AD-36/AD-39: the statement S3Buckets allows s3:PutBucketCORS (CORS rule of the shop bucket) on du-* only', () => {
    const buckets = statements.find((s) => s.Sid === 'S3Buckets')!;
    expect(actions(buckets)).toContain('s3:PutBucketCORS');
    expect(resources(buckets)).toContain('arn:${AWS::Partition}:s3:::du-*');
    expect(statements.filter((s) => actions(s).includes('s3:PutBucketCORS'))).toHaveLength(1);
  });

  it('replaces AdministratorAccess on the exec role when no policies are passed', () => {
    const arns = template.Resources.CloudFormationExecutionRole.Properties.ManagedPolicyArns;
    expect(arns['Fn::If'][0]).toBe('HasCloudFormationExecutionPolicies');
    expect(arns['Fn::If'][1]).toEqual({ Ref: 'CloudFormationExecutionPolicies' });
    expect(JSON.stringify(arns)).toContain('{"Ref":"CloudFormationExecutionPolicy"}');
    expect(JSON.stringify(arns)).toContain('{"Ref":"CloudFormationExecutionPolicy2"}');
    expect(JSON.stringify(template)).not.toContain('AdministratorAccess');
  });

  it('only allows, never uses wildcard actions or full service access', () => {
    for (const s of statements) {
      expect(s.Effect).toBe('Allow');
      for (const a of actions(s)) {
        expect(a).not.toBe('*');
        expect(a).not.toMatch(/^[a-z0-9-]+:\*$/);
      }
    }
    expect(new Set(statements.map((s) => s.Sid)).size).toBe(statements.length);
  });

  it('limits IAM to role/du-*, role/windsports-*, policy/du-* and the GitHub OIDC provider, with single actions', () => {
    const iam = statements.filter((s) => actions(s).some((a) => a.startsWith('iam:')));
    for (const s of iam) {
      for (const a of actions(s)) expect(a).toMatch(/^iam:[A-Za-z]+$/);
      for (const r of [s.Resource].flat()) {
        expect(JSON.stringify(r)).toMatch(
          /^\{"Fn::Sub":"arn:\$\{AWS::Partition\}:iam::\$\{AWS::AccountId\}:(role\/du-\*|role\/windsports-\*|policy\/du-\*|oidc-provider\/token\.actions\.githubusercontent\.com)"\}$/,
        );
      }
    }
    expect(allActions).toContain('iam:PassRole');
  });

  it('attaches managed policies only from the allowed list', () => {
    const attach = statements.filter((s) => actions(s).includes('iam:AttachRolePolicy'));
    expect(attach).toHaveLength(1);
    const allowed = attach[0].Condition?.ArnEquals?.['iam:PolicyARN'];
    expect(allowed).toEqual(
      ALLOWED_MANAGED_POLICIES.map((p) => ({ 'Fn::Sub': `arn:\${AWS::Partition}:iam::aws:policy/${p}` })),
    );
  });

  it('every managed policy the stacks attach is in the allowed list', () => {
    expect(managedPolicyArns.length).toBeGreaterThan(0);
    for (const arn of managedPolicyArns) {
      expect(ALLOWED_MANAGED_POLICIES.some((p) => arn.includes(`:iam::aws:policy/${p}"`))).toBe(true);
    }
  });

  it('limits Lambda to function:du-* and function:windsports-*, DynamoDB to table/du-* and table/windsports-*', () => {
    const sub = (suffix: string) => ({ 'Fn::Sub': 'arn:${AWS::Partition}:' + suffix });
    for (const s of statements) {
      if (actions(s).some((a) => a.startsWith('lambda:'))) {
        expect(s.Resource).toEqual([
          sub('lambda:${AWS::Region}:${AWS::AccountId}:function:du-*'),
          sub('lambda:${AWS::Region}:${AWS::AccountId}:function:windsports-*'),
        ]);
      }
      if (actions(s).some((a) => a.startsWith('dynamodb:'))) {
        expect(s.Resource).toEqual([
          sub('dynamodb:${AWS::Region}:${AWS::AccountId}:table/du-*'),
          sub('dynamodb:${AWS::Region}:${AWS::AccountId}:table/windsports-*'),
        ]);
      }
    }
  });

  it('E06-REQ-16: windsports-* only next to du-* in the CloudFormation, Lambda, Logs, DynamoDB and IAM role statements', () => {
    const withWindsports = statements.filter((s) => resources(s).includes('windsports'));
    expect(withWindsports.map((s) => s.Sid).sort()).toEqual(
      ['CloudFormationOutputs', 'DynamoDbTables', 'IamManagedPolicyAttachments', 'IamRoles', 'LambdaFunctions', 'LogGroups'].sort(),
    );
    for (const s of withWindsports) {
      const list = [s.Resource].flat().map((r) => JSON.stringify(r));
      // Every windsports-* resource is the twin of a du-* resource of the same statement, nothing broader.
      for (const r of list.filter((x) => x.includes('windsports'))) {
        expect(r).toMatch(/[/:]windsports-\*(\/\*)?"\}$/);
        expect(list).toContain(r.replace('windsports-*', 'du-*'));
      }
    }
    // No statement allows a name wildcard across projects (e.g. function:* or role/*).
    for (const s of statements) {
      for (const r of [s.Resource].flat()) {
        expect(JSON.stringify(r)).not.toMatch(/(function:|table\/|role\/|stack\/|log-group:\/aws\/lambda\/)\*/);
      }
    }
  });

  it('covers every resource type of every synthesized stack', () => {
    expect(resourceTypes.size).toBeGreaterThan(10);
    for (const type of resourceTypes) {
      if (type === 'AWS::CDK::Metadata') continue;
      if (type.startsWith('Custom::') || type === 'AWS::CloudFormation::CustomResource') {
        expect(allActions, type).toContain('lambda:InvokeFunction');
        continue;
      }
      const namespace = type.split('::')[1];
      const prefix = SERVICE_PREFIX[namespace];
      expect(prefix, `${type} has no allowed service`).toBeDefined();
      expect(
        allActions.some((a) => a.startsWith(`${prefix}:`)),
        `${type}: no ${prefix}:* action`,
      ).toBe(true);
    }
  });

  it('keeps Cognito, Scheduler, SNS and CloudWatch for the admin and stats stacks', () => {
    for (const prefix of ['cognito-idp:CreateUserPool', 'scheduler:CreateSchedule', 'sns:CreateTopic', 'cloudwatch:PutMetricAlarm']) {
      expect(allActions).toContain(prefix);
    }
  });
});
