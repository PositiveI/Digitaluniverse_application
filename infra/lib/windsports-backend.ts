// Stack windsports-backend (E06, Story 6.1; AD-42): raw-data table windsports-events and the Lambda
// windsports-ingest behind POST /statistic of the REST API windsports-statistics (console, not in CDK).
// Own stack of the Windsports app, not a du- stack (AD-11 stays as is for the du- stacks): every name
// starts with windsports-, every resource is tagged project=windsports and never project=digitaluniverse.
import { Duration, RemovalPolicy, Stack, Tags, type App, type StackProps } from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import { fileURLToPath } from 'node:url';
import { WINDSPORTS_API, WINDSPORTS_EVENTS_TABLE, WINDSPORTS_INGEST_FUNCTION } from '../../shared/src/windsports-events.ts';
import type { WindsportsRawSource } from './windsports-stats.ts';

export const INGEST_HANDLER_FILE = fileURLToPath(new URL('../../windsports/src/handler.ts', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const LOCK_FILE = fileURLToPath(new URL('../../package-lock.json', import.meta.url));

/** Role of windsports-ingest (named, so the bootstrap's IAM statements can limit it to role/windsports-*). */
export const INGEST_ROLE_NAME = 'windsports-ingest-role';
/** Tag value of this stack (E06-REQ-10). */
export const WINDSPORTS_PROJECT = 'windsports';

export interface WindsportsBackendStackProps extends StackProps {
  /** daten.csv of the app: windsports-ingest appends to it while CSV_ENABLED is true (E06-REQ-07). */
  readonly raw: WindsportsRawSource;
  /** Double writing to daten.csv (E06-REQ-07); default true until Story 6.4 switches it off. */
  readonly csvEnabled?: boolean;
}

export class WindsportsBackendStack extends Stack {
  readonly table: dynamodb.Table;
  readonly role: iam.Role;
  readonly function: nodejs.NodejsFunction;
  readonly logGroup: logs.LogGroup;

  constructor(app: App, id: string, props: WindsportsBackendStackProps) {
    super(app, id, props);
    const { raw } = props;
    const csvEnabled = props.csvEnabled ?? true;

    // E06-REQ-10: the app-wide Tags.of(app) of buildDuApp sets project=digitaluniverse on every resource;
    // this tag with a higher priority replaces it in this stack (the stack tag itself comes from props.tags).
    Tags.of(this).add('project', WINDSPORTS_PROJECT, { priority: 300 });

    // E06-REQ-11/12, AD-42: key id (S), on demand, PITR; kept when the stack is deleted or the table replaced.
    this.table = new dynamodb.Table(this, 'EventsTable', {
      tableName: WINDSPORTS_EVENTS_TABLE,
      partitionKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      encryption: dynamodb.TableEncryption.DEFAULT,
    });

    this.logGroup = new logs.LogGroup(this, 'IngestLogs', {
      logGroupName: `/aws/lambda/${WINDSPORTS_INGEST_FUNCTION}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    // E06-REQ-13/14: besides the basic execution role only PutItem on the table and Get/Put on daten.csv.
    this.role = new iam.Role(this, 'IngestRole', {
      roleName: INGEST_ROLE_NAME,
      description: 'windsports-ingest: PutItem on windsports-events, read and write daten.csv (E06-REQ-13/14)',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')],
    });
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'PutWindsportsEvents',
        actions: ['dynamodb:PutItem'],
        resources: [this.table.tableArn],
      }),
    );
    this.role.addToPolicy(
      new iam.PolicyStatement({
        sid: 'AppendWindsportsCsv',
        actions: ['s3:GetObject', 's3:PutObject'],
        resources: [`arn:${this.partition}:s3:::${raw.bucketName}/${raw.key}`],
      }),
    );

    // Assumption of the story: 512 MB and 25 s like windsports-data since 2026-12-25, because rewriting
    // the CSV takes time while it is still written.
    this.function = new nodejs.NodejsFunction(this, 'IngestFunction', {
      functionName: WINDSPORTS_INGEST_FUNCTION,
      description: 'Windsports app: POST /statistic writes one item per call to windsports-events (E06, AD-42)',
      entry: INGEST_HANDLER_FILE,
      handler: 'handler',
      projectRoot: REPO_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(25),
      role: this.role,
      logGroup: this.logGroup,
      environment: {
        TABLE_NAME: this.table.tableName,
        CSV_ENABLED: String(csvEnabled),
        CSV_BUCKET: raw.bucketName,
        CSV_KEY: raw.key,
      },
      bundling: {
        // Bundle everything, also the AWS SDK: no dependency on the runtime's SDK.
        externalModules: [],
        minify: true,
        sourceMap: false,
        forceDockerBundling: false,
      },
    });

    // E06-REQ-13: only POST /statistic on the stage windsports of the API windsports-statistics may invoke it.
    this.function.addPermission('InvokeFromStatisticApi', {
      principal: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      action: 'lambda:InvokeFunction',
      sourceArn: `arn:${this.partition}:execute-api:${WINDSPORTS_API.region}:${this.account}:${WINDSPORTS_API.restApiId}/${WINDSPORTS_API.stage}/${WINDSPORTS_API.httpMethod}${WINDSPORTS_API.resourcePath}`,
      sourceAccount: this.account,
    });
  }
}
