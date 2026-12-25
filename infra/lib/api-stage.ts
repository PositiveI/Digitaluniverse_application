// Stack du-<stage>-api (AD-16, AD-17, AD-18, AD-21, E04-REQ-18/19/24/25/58/61): the order table, the Lambdas
// orders-public and orders-admin, the HTTP API with throttling and the Cognito user pool of the admin with
// a JWT authorizer on every route below /api/admin/. CloudFront in du-<stage>-web forwards /api/* to it.
// No reference to du-shared: CI deploys only du-<stage>-* stacks (the SES identity ARN is a plain string).
import { CfnOutput, Duration, RemovalPolicy, Stack, type App, type Environment } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { ApiData } from '../../api/src/orders-public.ts';
import { ADMIN_ENTRY, API_ENTRY, LOCK_FILE, PROJECT_ROOT, writeApiDataModule } from './api-data.ts';

/** Throttling of the $default stage (AD-16, E04-REQ-18). */
export const API_RATE_LIMIT = 10;
export const API_BURST_LIMIT = 20;
/** Domain identity of SES (du-shared, AD-20). */
export const MAIL_DOMAIN = 'digitaluniverse.ch';
export const MAIL_FROM = 'Digital Universe <info@digitaluniverse.ch>';
export const OPERATOR_EMAIL = 'info@digitaluniverse.ch';
/** Key prefixes orders-public may touch (dynamodb:LeadingKeys, AD-17). */
export const PUBLIC_KEY_PREFIXES = ['IDEMP#*', 'COUNTER#*', 'ORDER#*'];
/** Key prefix orders-admin may read and update (dynamodb:LeadingKeys, AD-17). */
export const ADMIN_KEY_PREFIXES = ['ORDER#*'];
/** Index of the order list (Query, newest first). */
export const LIST_INDEX = 'GSI1';
/** Routes of orders-admin (contract.yaml), each behind the JWT authorizer; the catch-all answers 404. */
export const ADMIN_ROUTES: ReadonlyArray<{ path: string; method: apigwv2.HttpMethod }> = [
  { path: '/api/admin/orders', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/orders/{orderNumber}', method: apigwv2.HttpMethod.PATCH },
  { path: '/api/admin/orders/{orderNumber}/status', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/orders/{orderNumber}/mail', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/{proxy+}', method: apigwv2.HttpMethod.ANY },
];

/** What the admin page reads from /admin/config.json (AD-21): no secret, the client has none. */
export interface AdminConfig {
  readonly region: string;
  readonly userPoolId: string;
  readonly clientId: string;
  /** Hosted login of the user pool, e.g. https://du-test-admin-386691060292.auth.eu-central-1.amazoncognito.com */
  readonly authDomain: string;
}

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
  readonly ordersAdmin: nodejs.NodejsFunction;
  readonly userPool: cognito.UserPool;
  readonly adminClient: cognito.UserPoolClient;
  readonly userPoolDomain: cognito.UserPoolDomain;
  readonly httpApi: apigwv2.HttpApi;
  readonly defaultStage: apigwv2.HttpStage;

  constructor(app: App, props: ApiStageProps) {
    const { stage, env, tags, data, siteUrl } = props;
    const stackName = `du-${stage}-api`;
    this.stack = new Stack(app, stackName, {
      stackName,
      env,
      tags,
      description: `digitaluniverse ${stage}: order API (table, Lambdas orders-public and orders-admin, HTTP API, admin user pool)`,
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

    // AD-17: orders-admin lists (Query GSI1), reads and updates ORDER# items; never Put, Delete or Scan.
    const adminFunctionName = `du-${stage}-orders-admin`;
    const adminLogGroup = new logs.LogGroup(this.stack, 'OrdersAdminLogs', {
      logGroupName: `/aws/lambda/${adminFunctionName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.ordersAdmin = new nodejs.NodejsFunction(this.stack, 'OrdersAdmin', {
      functionName: adminFunctionName,
      description: 'GET/PATCH/POST /api/admin/* (contract.yaml listOrders, setStatus, updateOrderFlags, resendStatusMail)',
      entry: ADMIN_ENTRY,
      handler: 'handler',
      projectRoot: PROJECT_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: adminLogGroup,
      environment: { TABLE_NAME: this.table.tableName, MAIL_FROM, SITE_URL: siteUrl },
      bundling: {
        format: nodejs.OutputFormat.CJS,
        minify: true,
        sourceMap: false,
        bundleAwsSDK: true,
        inject: [writeApiDataModule(data)],
      },
    });
    this.ordersAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'OrdersListQuery',
        actions: ['dynamodb:Query'],
        resources: [`${this.table.tableArn}/index/${LIST_INDEX}`],
      }),
    );
    this.ordersAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'OrdersReadUpdate',
        actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': ADMIN_KEY_PREFIXES } },
      }),
    );
    this.ordersAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'SendFromDomainIdentity',
        actions: ['ses:SendEmail'],
        resources: [`arn:${this.stack.partition}:ses:${this.stack.region}:${this.stack.account}:identity/${MAIL_DOMAIN}`],
      }),
    );

    // AD-21, E04-REQ-24/58: one operator, created by hand; password and TOTP on every sign-in, no sign-up.
    this.userPool = new cognito.UserPool(this.stack, 'AdminUserPool', {
      userPoolName: `du-${stage}-admin`,
      featurePlan: cognito.FeaturePlan.LITE,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: { sms: false, otp: true },
      passwordPolicy: { minLength: 14, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    this.userPoolDomain = this.userPool.addDomain('AdminDomain', {
      cognitoDomain: { domainPrefix: `du-${stage}-admin-${env.account}` },
    });
    // Authorization code with PKCE, no secret (a static page cannot keep one); tokens for one hour.
    this.adminClient = this.userPool.addClient('AdminClient', {
      userPoolClientName: `du-${stage}-admin`,
      generateSecret: false,
      authFlows: {},
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID],
        callbackUrls: [`${siteUrl}/admin/`],
        logoutUrls: [`${siteUrl}/admin/`],
      },
      preventUserExistenceErrors: true,
      accessTokenValidity: Duration.hours(1),
      idTokenValidity: Duration.hours(1),
      refreshTokenValidity: Duration.hours(12),
      enableTokenRevocation: true,
    });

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
    // E04-REQ-25: without a valid access token of this pool API Gateway answers 401 itself,
    // on every admin route, including paths the contract does not know ({proxy+}).
    const authorizer = new HttpJwtAuthorizer(
      'AdminAuthorizer',
      `https://cognito-idp.${this.stack.region}.${this.stack.urlSuffix}/${this.userPool.userPoolId}`,
      { authorizerName: `du-${stage}-admin`, jwtAudience: [this.adminClient.userPoolClientId] },
    );
    const adminIntegration = new HttpLambdaIntegration('OrdersAdminIntegration', this.ordersAdmin);
    for (const route of ADMIN_ROUTES) {
      this.httpApi.addRoutes({ path: route.path, methods: [route.method], integration: adminIntegration, authorizer });
    }

    new CfnOutput(this.stack, 'ApiEndpoint', { value: this.httpApi.apiEndpoint });
    new CfnOutput(this.stack, 'OrdersTableName', { value: this.table.tableName });
    new CfnOutput(this.stack, 'AdminUserPoolId', { value: this.userPool.userPoolId, description: 'User pool of the admin: create the operator here (README)' });
    new CfnOutput(this.stack, 'AdminLoginDomain', { value: this.userPoolDomain.baseUrl() });
  }

  /** Values of /admin/config.json for the web stack of the stage (AD-21). */
  get adminConfig(): AdminConfig {
    return {
      region: this.stack.region,
      userPoolId: this.userPool.userPoolId,
      clientId: this.adminClient.userPoolClientId,
      authDomain: this.userPoolDomain.baseUrl(),
    };
  }

  /** Host name of the API for the CloudFront origin: https://<id>.execute-api.<region>.amazonaws.com -> host. */
  get apiDomainName(): string {
    return `${this.httpApi.apiId}.execute-api.${this.stack.region}.${this.stack.urlSuffix}`;
  }
}
