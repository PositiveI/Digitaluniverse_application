import { Duration, RemovalPolicy, Stack, TimeZone } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import type * as s3 from 'aws-cdk-lib/aws-s3';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import { fileURLToPath } from 'node:url';

export const STATS_HANDLER_FILE = fileURLToPath(new URL('../../stats/src/handler.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK_FILE = fileURLToPath(new URL('../../package-lock.json', import.meta.url));

/** Key of the usage-figures file in the DataBucket; served as /data/windsports-stats.json (AD-25). */
export const STATS_KEY = 'data/windsports-stats.json';
/** Countries below this number of watches are not listed (AD-27, Decision D-1). */
export const MIN_WATCHES_PER_COUNTRY = 10;
/** Daily at 03:15 Europe/Zurich (AD-29). */
export const STATS_SCHEDULE = 'cron(15 3 * * ? *)';
/** Namespace and name of the metric the job writes after a successful run (Embedded Metric Format). */
export const STATS_METRIC_NAMESPACE = 'digitaluniverse/windsports-stats';
export const STATS_METRIC_NAME = 'StatsWritten';

/** The raw data of the Windsports app: one object, read only (AD-24). Not managed by this project. */
export interface WindsportsRawSource {
  readonly bucketName: string;
  readonly key: string;
}

/**
 * Raw-data source of the usage-figures job (Story 6.2). The source decides the configuration and the
 * rights together, so the role never holds rights on both sources:
 * - csv: daten.csv with s3:GetObject on that one object (AD-24, Story 3.2);
 * - table: the table windsports-events of the stack windsports-backend, referenced by name only
 *   (no import, no export, E06-REQ-33), with dynamodb:Scan and dynamodb:Query only (AD-44).
 */
export type WindsportsStatsSource =
  | { readonly kind: 'csv'; readonly raw: WindsportsRawSource }
  | { readonly kind: 'table'; readonly tableName: string };

export interface WindsportsStatsJobProps {
  /** Stage name, e.g. "test"; names are du-<stage>-…. */
  readonly stage: string;
  /** Bucket for /data/* (AD-25); the job reads and writes only STATS_KEY in it. */
  readonly dataBucket: s3.IBucket;
  /** Raw data to count: daten.csv or the table windsports-events (switch in du-app.ts). */
  readonly source: WindsportsStatsSource;
  /** Address of the alarm e-mails (AD-30: same as the budget mail). */
  readonly alarmEmail: string;
}

/**
 * Usage-figures job of the microsite Windsports (E02, Story 3.2; AD-24, AD-29, AD-30): Lambda
 * du-<stage>-windsports-stats from stats/src/handler.ts, started daily by EventBridge Scheduler,
 * two alarms to an SNS topic with an e-mail subscription.
 *
 * Deviation from AD-29 (no reserved concurrency 1): the account limit of 10 concurrent executions
 * leaves no room for a reservation (AWS keeps 10 unreserved). Parallel runs cannot overwrite each
 * other because the job writes conditionally (If-Match / If-None-Match); the async retries
 * of a failed run (at most 2) run one after the other. With a higher quota, add `reservedConcurrentExecutions: 1`.
 */
export class WindsportsStatsJob extends Construct {
  readonly function: nodejs.NodejsFunction;
  readonly topic: sns.Topic;
  readonly schedule: scheduler.Schedule;
  readonly errorsAlarm: cloudwatch.Alarm;
  readonly missingAlarm: cloudwatch.Alarm;

  constructor(scope: Construct, id: string, props: WindsportsStatsJobProps) {
    super(scope, id);
    const { stage, dataBucket, source, alarmEmail } = props;
    const functionName = `du-${stage}-windsports-stats`;

    const logGroup = new logs.LogGroup(this, 'LogGroup', {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.function = new nodejs.NodejsFunction(this, 'Function', {
      functionName,
      description: `digitaluniverse ${stage}: daily Windsports usage figures (E02, AD-25 to AD-30, AD-44)`,
      entry: STATS_HANDLER_FILE,
      handler: 'handler',
      projectRoot: REPO_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(60),
      // AD-29: the scheduler invokes asynchronously; its RetryPolicy covers only failed invokes, so
      // failed runs are retried here (at most 2, sequentially; the conditional write still guards).
      retryAttempts: 2,
      maxEventAge: Duration.hours(1),
      logGroup,
      environment: {
        STAGE: stage,
        RAW_SOURCE: source.kind,
        ...(source.kind === 'csv' ? { RAW_BUCKET: source.raw.bucketName, RAW_KEY: source.raw.key } : { RAW_TABLE: source.tableName }),
        DATA_BUCKET: dataBucket.bucketName,
        DATA_KEY: STATS_KEY,
        MIN_WATCHES_PER_COUNTRY: String(MIN_WATCHES_PER_COUNTRY),
      },
      bundling: {
        // Bundle everything, also the AWS SDK (arch-epic «Stack»): no dependency on the runtime's SDK.
        externalModules: [],
        minify: true,
        sourceMap: false,
        // Local esbuild (infra devDependency), never Docker.
        forceDockerBundling: false,
      },
    });

    if (source.kind === 'csv') {
      // AD-24: on the Windsports app exactly one object, read only. Nothing else of the app is touched.
      this.function.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'ReadWindsportsRawData',
          actions: ['s3:GetObject'],
          resources: [`arn:aws:s3:::${source.raw.bucketName}/${source.raw.key}`],
        }),
      );
    } else {
      // AD-44, E06-REQ-27/28: on the table only Scan and Query, no right on daten.csv. The table belongs
      // to the stack windsports-backend; it is referenced by its ARN from the name, never imported.
      const { account, region } = Stack.of(this);
      this.function.addToRolePolicy(
        new iam.PolicyStatement({
          sid: 'ReadWindsportsEvents',
          actions: ['dynamodb:Scan', 'dynamodb:Query'],
          resources: [`arn:aws:dynamodb:${region}:${account}:table/${source.tableName}`],
        }),
      );
    }
    // AD-25: only the one file in the own DataBucket. ListBucket on the bucket (it holds only this
    // file) so a missing file answers NoSuchKey (first run) instead of AccessDenied; S3's implicit
    // list check for a missing key carries no s3:prefix, so the statement has no condition.
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ReadWriteStatsFile',
        actions: ['s3:GetObject', 's3:PutObject'],
        resources: [dataBucket.arnForObjects(STATS_KEY)],
      }),
    );
    this.function.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ListStatsFile',
        actions: ['s3:ListBucket'],
        resources: [dataBucket.bucketArn],
      }),
    );

    // AD-29: daily 03:15 Europe/Zurich, at most 2 retries, events older than 1 h are dropped.
    this.schedule = new scheduler.Schedule(this, 'Schedule', {
      scheduleName: functionName,
      description: 'Daily Windsports usage figures (AD-29)',
      schedule: scheduler.ScheduleExpression.expression(STATS_SCHEDULE, TimeZone.EUROPE_ZURICH),
      target: new schedulerTargets.LambdaInvoke(this.function, {
        input: scheduler.ScheduleTargetInput.fromObject({}),
        retryAttempts: 2,
        maxEventAge: Duration.hours(1),
      }),
    });

    // AD-30: alarms by e-mail to the operator.
    this.topic = new sns.Topic(this, 'AlarmTopic', {
      topicName: `du-${stage}-alarms`,
      displayName: `digitaluniverse ${stage} alarms`,
    });
    this.topic.addSubscription(new subscriptions.EmailSubscription(alarmEmail));
    const notify = new cwActions.SnsAction(this.topic);

    // Alarm 1: any failed run (E02-REQ-27). No run in the hour = no data = OK.
    this.errorsAlarm = new cloudwatch.Alarm(this, 'ErrorsAlarm', {
      alarmName: `${functionName}-errors`,
      alarmDescription: `Windsports usage-figures job ${stage} failed; the last valid file stays (E02-REQ-12).`,
      metric: this.function.metricErrors({ period: Duration.hours(1), statistic: cloudwatch.Stats.SUM }),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    // Alarm 2: no file written for 2 days; missing data counts as breach.
    this.missingAlarm = new cloudwatch.Alarm(this, 'NotWrittenAlarm', {
      alarmName: `${functionName}-not-written`,
      alarmDescription: `Windsports usage figures ${stage} not written for 2 days.`,
      metric: new cloudwatch.Metric({
        namespace: STATS_METRIC_NAMESPACE,
        metricName: STATS_METRIC_NAME,
        dimensionsMap: { Stage: stage },
        statistic: cloudwatch.Stats.SUM,
        period: Duration.days(1),
      }),
      threshold: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 2,
      datapointsToAlarm: 2,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    for (const alarm of [this.errorsAlarm, this.missingAlarm]) alarm.addAlarmAction(notify);
  }
}
