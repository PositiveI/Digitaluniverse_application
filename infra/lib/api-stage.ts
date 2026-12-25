// Stack du-<stage>-api (AD-16, AD-17, AD-18, E04-REQ-18/19/61): the order table, the Lambda
// orders-public and the HTTP API with throttling. CloudFront in du-<stage>-web forwards /api/* to it.
// No reference to du-shared: CI deploys only du-<stage>-* stacks (the SES identity ARN is a plain string).
import { CfnOutput, Duration, RemovalPolicy, Stack, type App, type Environment } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { ApiData } from '../../api/src/orders-public.ts';
import { API_ENTRY, LOCK_FILE, PROJECT_ROOT, writeApiDataModule } from './api-data.ts';

/** Throttling of the $default stage (AD-16, E04-REQ-18). */
export const API_RATE_LIMIT = 10;
export const API_BURST_LIMIT = 20;
/** Domain identity of SES (du-shared, AD-20). */
export const MAIL_DOMAIN = 'digitaluniverse.ch';
export const MAIL_FROM = 'Digital Universe <info@digitaluniverse.ch>';
export const OPERATOR_EMAIL = 'info@digitaluniverse.ch';
/** Key prefixes orders-public may touch (dynamodb:LeadingKeys, AD-17). */
export const PUBLIC_KEY_PREFIXES = ['IDEMP#*', 'COUNTER#*', 'ORDER#*'];

export interface ApiStageProps {
  /** Stage name, e.g. "test": stack du-<stage>-api, table du-<stage>-orders. */
  readonly stage: string;
  /** Public site, e.g. https://test.digitaluniverse.ch (links in mails). */
  readonly siteUrl: string;
  readonly env: Required<Environment>;
  readonly tags: Record<string, string>;
  /** Catalogue, mail templates and QR image bundled into the Lambda (api-data.ts). */
  readonly data: ApiData;
}

export class ApiStage {
  readonly stack: Stack;
  readonly table: dynamodb.Table;
  readonly ordersPublic: nodejs.NodejsFunction;
  readonly httpApi: apigwv2.HttpApi;
  readonly defaultStage: apigwv2.HttpStage;

  constructor(app: App, props: ApiStageProps) {
    const { stage, env, tags, data, siteUrl } = props;
    const stackName = `du-${stage}-api`;
    this.stack = new Stack(app, stackName, {
      stackName,
      env,
      tags,
      description: `digitaluniverse ${stage}: order API (table, Lambda orders-public, HTTP API)`,
    });

    // E04-REQ-19/61, D-3: orders are never deleted; only IDEMP# items carry expireAt (TTL 24 h).
    this.table = new dynamodb.Table(this.stack, 'OrdersTable', {
      tableName: `du-${stage}-orders`,
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
      // Encryption with the AWS owned key (arch «Data schema»).
      encryption: dynamodb.TableEncryption.DEFAULT,
      timeToLiveAttribute: 'expireAt',
    });
    // Order list of the admin (Story 2.3): GSI1PK = "ORDER", GSI1SK = timestamps.ordered.
    this.table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
    });

    const functionName = `du-${stage}-orders-public`;
    const logGroup = new logs.LogGroup(this.stack, 'OrdersPublicLogs', {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    this.ordersPublic = new nodejs.NodejsFunction(this.stack, 'OrdersPublic', {
      functionName,
      description: 'POST /api/orders (contract.yaml createOrder)',
      entry: API_ENTRY,
      handler: 'handler',
      projectRoot: PROJECT_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup,
      environment: {
        TABLE_NAME: this.table.tableName,
        MAIL_FROM,
        OPERATOR_EMAIL,
        SITE_URL: siteUrl,
      },
      bundling: {
        format: nodejs.OutputFormat.CJS,
        minify: true,
        sourceMap: false,
        // SES v2 inline attachments need a newer SDK than the one in the runtime: bundle it.
        bundleAwsSDK: true,
        // Catalogue, templates and QR replace the global __DU_API_DATA__ at build time (api-data.ts).
        inject: [writeApiDataModule(data)],
      },
    });

    // AD-17: only GetItem, PutItem, UpdateItem on IDEMP#, COUNTER#, ORDER#; never Query, Scan or DeleteItem.
    this.ordersPublic.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'OrdersTableCreateOnly',
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': PUBLIC_KEY_PREFIXES } },
      }),
    );
    // AD-17, AD-20: send only from the domain identity digitaluniverse.ch.
    this.ordersPublic.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'SendFromDomainIdentity',
        actions: ['ses:SendEmail'],
        resources: [`arn:${this.stack.partition}:ses:${this.stack.region}:${this.stack.account}:identity/${MAIL_DOMAIN}`],
      }),
    );

    this.httpApi = new apigwv2.HttpApi(this.stack, 'HttpApi', {
      apiName: `du-${stage}-api`,
      description: `digitaluniverse ${stage}: order API behind CloudFront /api/*`,
      createDefaultStage: false,
    });
    // E04-REQ-18: rate 10 per second, burst 20; more requests get 429 from API Gateway.
    this.defaultStage = new apigwv2.HttpStage(this.stack, 'DefaultStage', {
      httpApi: this.httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: API_RATE_LIMIT, burstLimit: API_BURST_LIMIT },
    });
    this.httpApi.addRoutes({
      path: '/api/orders',
      methods: [apigwv2.HttpMethod.POST],
      integration: new HttpLambdaIntegration('OrdersPublicIntegration', this.ordersPublic),
    });

    new CfnOutput(this.stack, 'ApiEndpoint', { value: this.httpApi.apiEndpoint });
    new CfnOutput(this.stack, 'OrdersTableName', { value: this.table.tableName });
  }

  /** Host name of the API for the CloudFront origin: https://<id>.execute-api.<region>.amazonaws.com -> host. */
  get apiDomainName(): string {
    return `${this.httpApi.apiId}.execute-api.${this.stack.region}.${this.stack.urlSuffix}`;
  }
}
