// CDK assertions for the usage-figures job of the microsite Windsports (E02, Story 3.2):
// AD-24 (read only one object of the app), AD-25 (DataBucket and /data/*), AD-29 (schedule),
// AD-30 (alarms) in du-test-web and du-prod-web.
import { App, type CfnElement, type Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildDuApp, OPERATOR_EMAIL, WINDSPORTS_RAW } from '../lib/du-app.ts';
import type { WebStage } from '../lib/web-stage.ts';
import { MIN_WATCHES_PER_COUNTRY, STATS_KEY, STATS_METRIC_NAME, STATS_METRIC_NAMESPACE } from '../lib/windsports-stats.ts';

/** Managed cache policy CachingOptimized. */
const CACHING_OPTIMIZED_ID = '658327ea-f89d-4fab-a63d-7e88639e58f6';
const RAW_OBJECT_ARN = `arn:aws:s3:::${WINDSPORTS_RAW.bucketName}/${WINDSPORTS_RAW.key}`;

let stacks: ReturnType<typeof buildDuApp>;

beforeAll(() => {
  const siteDir = mkdtempSync(join(tmpdir(), 'du-site-'));
  writeFileSync(join(siteDir, '404.html'), '<!doctype html>');
  const cdkJson = JSON.parse(readFileSync(fileURLToPath(new URL('../cdk.json', import.meta.url)), 'utf8'));
  stacks = buildDuApp(new App({ context: cdkJson.context }), { siteDir });
});

/** All string leaves of a value with their path. */
function strings(value: unknown, path = ''): Array<{ path: string; value: string }> {
  if (typeof value === 'string') return [{ path, value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${path}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, `${path}.${k}`));
  return [];
}

const logicalId = (stack: Stack, construct: { node: { defaultChild?: unknown } }) =>
  stack.getLogicalId(construct.node.defaultChild as CfnElement);

describe.each(['test', 'prod'] as const)('du-%s-web: usage-figures job', (stage) => {
  let web: WebStage;
  let template: Template;
  let resources: Record<string, { Type: string; Properties?: Record<string, unknown>; DeletionPolicy?: string }>;
  let fnId: string;
  let roleId: string;
  let dataBucketId: string;
  let topicId: string;

  beforeAll(() => {
    web = stacks[stage];
    template = Template.fromStack(web.webStack);
    resources = template.toJSON().Resources;
    fnId = logicalId(web.webStack, web.statsJob.function);
    roleId = logicalId(web.webStack, web.statsJob.function.role as never);
    dataBucketId = logicalId(web.webStack, web.dataBucket);
    topicId = logicalId(web.webStack, web.statsJob.topic);
  });

  const jobStatements = () => {
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((p) =>
      JSON.stringify(p.Properties.Roles).includes(`"${roleId}"`),
    );
    expect(policies).toHaveLength(1);
    return policies[0].Properties.PolicyDocument.Statement as Array<Record<string, unknown>>;
  };

  it('Lambda du-<stage>-windsports-stats: nodejs26.x, arm64, 512 MB, 60 s, configuration from CDK', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      FunctionName: `du-${stage}-windsports-stats`,
      Runtime: 'nodejs26.x',
      Architectures: ['arm64'],
      MemorySize: 512,
      Timeout: 60,
      Handler: 'index.handler',
      Environment: {
        Variables: {
          STAGE: stage,
          RAW_BUCKET: WINDSPORTS_RAW.bucketName,
          RAW_KEY: 'daten.csv',
          DATA_BUCKET: { Ref: dataBucketId },
          DATA_KEY: 'data/windsports-stats.json',
          MIN_WATCHES_PER_COUNTRY: '10',
        },
      },
      LoggingConfig: Match.objectLike({ LogGroup: Match.anyValue() }),
    });
    expect(STATS_KEY).toBe('data/windsports-stats.json');
    expect(MIN_WATCHES_PER_COUNTRY).toBe(10);
    // No reserved concurrency (account limit, see Design Notes of the plan); a failed async run is
    // retried at most 2 times within 1 h (AD-29; the scheduler's RetryPolicy covers only the invoke).
    expect(resources[fnId].Properties?.ReservedConcurrentExecutions).toBeUndefined();
    template.hasResourceProperties('AWS::Lambda::EventInvokeConfig', {
      FunctionName: { Ref: fnId },
      MaximumRetryAttempts: 2,
      MaximumEventAgeInSeconds: 3600,
    });
    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: `/aws/lambda/du-${stage}-windsports-stats`,
      RetentionInDays: 30,
    });
  });

  it('E02-REQ-08/AD-24: the job role has exactly one statement on the app bucket: s3:GetObject on daten.csv', () => {
    const statements = jobStatements();
    const onRaw = statements.filter((s) => strings(s).some((l) => l.value.includes(`:::${WINDSPORTS_RAW.bucketName}`)));
    expect(onRaw).toEqual([{ Sid: 'ReadWindsportsRawData', Action: 's3:GetObject', Effect: 'Allow', Resource: RAW_OBJECT_ARN }]);
  });

  it('AD-25: the job role may read and write only the stats file and list only its key', () => {
    const statements = jobStatements();
    expect(statements.map((s) => s.Sid).sort()).toEqual(['ListStatsFile', 'ReadWindsportsRawData', 'ReadWriteStatsFile']);
    expect(statements.find((s) => s.Sid === 'ReadWriteStatsFile')).toEqual({
      Sid: 'ReadWriteStatsFile',
      Action: ['s3:GetObject', 's3:PutObject'],
      Effect: 'Allow',
      Resource: { 'Fn::Join': ['', [{ 'Fn::GetAtt': [dataBucketId, 'Arn'] }, '/data/windsports-stats.json']] },
    });
    expect(statements.find((s) => s.Sid === 'ListStatsFile')).toEqual({
      Sid: 'ListStatsFile',
      Action: 's3:ListBucket',
      Effect: 'Allow',
      Resource: { 'Fn::GetAtt': [dataBucketId, 'Arn'] },
    });
    for (const s of statements) expect(strings(s.Resource).map((l) => l.value)).not.toContain('*');
  });

  it('E02-REQ-08: no resource manages the app bucket (no policy, notification, permission or tag on it)', () => {
    const bucket = WINDSPORTS_RAW.bucketName;
    for (const [id, resource] of Object.entries(resources)) {
      for (const leaf of strings(resource.Properties ?? {})) {
        if (leaf.value === bucket) {
          // Only as configuration of the job.
          expect(`${id}${leaf.path}`).toBe(`${fnId}.Environment.Variables.RAW_BUCKET`);
        }
        if (leaf.value.includes(`:::${bucket}`)) expect(leaf.value).toBe(RAW_OBJECT_ARN);
      }
    }
    for (const type of ['AWS::S3::BucketPolicy', 'AWS::Lambda::Permission', 'AWS::SNS::TopicPolicy']) {
      for (const resource of Object.values(template.findResources(type))) {
        expect(JSON.stringify(resource.Properties)).not.toContain(`"${bucket}"`);
        expect(JSON.stringify(resource.Properties)).not.toContain(`:::${bucket}`);
      }
    }
    expect(Object.keys(template.findResources('Custom::S3BucketNotifications'))).toHaveLength(0);
    // The only S3 bucket policies belong to own buckets.
    for (const resource of Object.values(template.findResources('AWS::S3::BucketPolicy'))) {
      expect(resource.Properties.Bucket).toEqual({ Ref: expect.any(String) });
    }
  });

  it('E02-REQ-07/AD-29: schedule daily 03:15 Europe/Zurich, max 2 retries, target is the job', () => {
    template.hasResourceProperties('AWS::Scheduler::Schedule', {
      Name: `du-${stage}-windsports-stats`,
      ScheduleExpression: 'cron(15 3 * * ? *)',
      ScheduleExpressionTimezone: 'Europe/Zurich',
      State: 'ENABLED',
      FlexibleTimeWindow: { Mode: 'OFF' },
      Target: Match.objectLike({
        Arn: { 'Fn::GetAtt': [fnId, 'Arn'] },
        Input: '{}',
        RetryPolicy: { MaximumRetryAttempts: 2, MaximumEventAgeInSeconds: 3600 },
      }),
    });
    template.resourceCountIs('AWS::Scheduler::Schedule', 1);
  });

  it('E02-REQ-27/AD-30: SNS topic with mail to the operator and two alarms on it', () => {
    expect(OPERATOR_EMAIL).toBe('info@digitaluniverse.ch');
    template.hasResourceProperties('AWS::SNS::Topic', { TopicName: `du-${stage}-alarms` });
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'info@digitaluniverse.ch',
      TopicArn: { Ref: topicId },
    });
    template.resourceCountIs('AWS::CloudWatch::Alarm', 2);
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: 'AWS/Lambda',
      MetricName: 'Errors',
      Dimensions: [{ Name: 'FunctionName', Value: { Ref: fnId } }],
      Statistic: 'Sum',
      Period: 3600,
      EvaluationPeriods: 1,
      Threshold: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
      AlarmActions: [{ Ref: topicId }],
    });
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      Namespace: STATS_METRIC_NAMESPACE,
      MetricName: STATS_METRIC_NAME,
      Dimensions: [{ Name: 'Stage', Value: stage }],
      Statistic: 'Sum',
      Period: 86400,
      EvaluationPeriods: 2,
      DatapointsToAlarm: 2,
      Threshold: 1,
      ComparisonOperator: 'LessThanThreshold',
      TreatMissingData: 'breaching',
      AlarmActions: [{ Ref: topicId }],
    });
    expect(STATS_METRIC_NAMESPACE).toBe('digitaluniverse/windsports-stats');
    expect(STATS_METRIC_NAME).toBe('StatsWritten');
  });

  it('AD-25: DataBucket private, SSE-S3, TLS only, versioned, old versions gone after 30 days, retained', () => {
    const bucket = resources[dataBucketId];
    expect(bucket.DeletionPolicy).toBe('Retain');
    expect(bucket.Properties).toMatchObject({
      PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
      BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      VersioningConfiguration: { Status: 'Enabled' },
      LifecycleConfiguration: { Rules: [expect.objectContaining({ NoncurrentVersionExpiration: { NoncurrentDays: 30 }, Status: 'Enabled' })] },
    });
    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      Bucket: { Ref: dataBucketId },
      PolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } }),
          Match.objectLike({ Effect: 'Allow', Action: 's3:GetObject', Principal: { Service: 'cloudfront.amazonaws.com' } }),
        ]),
      }),
    });
    template.hasOutput('DataBucketName', { Value: { Ref: dataBucketId } });
  });

  it('E02-REQ-29: behavior /data/* on the DataBucket without function; default behavior keeps lang-redirect', () => {
    const distribution = Object.values(template.findResources('AWS::CloudFront::Distribution'))[0];
    const config = distribution.Properties.DistributionConfig;
    const origin = config.Origins.find((o: { DomainName: unknown }) =>
      JSON.stringify(o.DomainName) === JSON.stringify({ 'Fn::GetAtt': [dataBucketId, 'RegionalDomainName'] }),
    );
    expect(origin).toBeDefined();
    expect(origin.OriginAccessControlId).toBeDefined();
    // Story 2.2 adds /api/* on test (AD-16); /data/* stays the bucket behavior.
    const dataBehaviors = config.CacheBehaviors.filter((b: { PathPattern: string }) => b.PathPattern === '/data/*');
    expect(dataBehaviors).toEqual([
      expect.objectContaining({
        PathPattern: '/data/*',
        TargetOriginId: origin.Id,
        ViewerProtocolPolicy: 'redirect-to-https',
        CachePolicyId: CACHING_OPTIMIZED_ID,
        Compress: true,
      }),
    ]);
    expect(dataBehaviors[0].FunctionAssociations).toBeUndefined();
    expect(config.DefaultCacheBehavior.TargetOriginId).not.toBe(origin.Id);
    expect(config.DefaultCacheBehavior.FunctionAssociations).toHaveLength(1);
  });

  it('E02-REQ-29: DeploySite never targets the DataBucket', () => {
    const deployments = Object.values(template.findResources('Custom::CDKBucketDeployment'));
    expect(deployments).toHaveLength(1);
    expect(deployments[0].Properties.DestinationBucketName).not.toEqual({ Ref: dataBucketId });
    expect(JSON.stringify(deployments[0].Properties)).not.toContain(dataBucketId);
    // Nor may the deployment role touch it.
    for (const policy of Object.values(template.findResources('AWS::IAM::Policy'))) {
      if (JSON.stringify(policy.Properties.Roles).includes(`"${roleId}"`)) continue;
      expect(JSON.stringify(policy.Properties.PolicyDocument)).not.toContain(dataBucketId);
    }
  });

  it('new resources carry project=digitaluniverse', () => {
    for (const type of ['AWS::Lambda::Function', 'AWS::IAM::Role', 'AWS::S3::Bucket', 'AWS::SNS::Topic', 'AWS::Logs::LogGroup']) {
      const found = Object.values(template.findResources(type));
      expect(found.length, type).toBeGreaterThan(0);
      for (const resource of found) {
        expect(resource.Properties.Tags, type).toEqual(expect.arrayContaining([{ Key: 'project', Value: 'digitaluniverse' }]));
      }
    }
  });
});
