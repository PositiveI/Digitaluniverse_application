// Stack du-<stage>-api (AD-16, AD-17, AD-18, AD-21, E04-REQ-18/19/24/25/58/61): the order table, the Lambdas
// orders-public and orders-admin, the HTTP API with throttling and the Cognito user pool of the admin with
// a JWT authorizer on every route below /api/admin/. CloudFront in du-<stage>-web forwards /api/* to it.
// Story 2.4 «Artikelpflege» (AD-33 to AD-40): the shop bucket with the public catalogue and the product
// images (CloudFront /data/shop/*), the Lambda products-admin and the one-time seed ProductsSeed.
// Story 6.3 «Windsports-Auswertung» (AD-43, AD-44): the Lambda windsports-admin behind GET /api/admin/windsports,
// reading the table windsports-events of the stack windsports-backend by its name only (never imported).
// No reference to du-shared: CI deploys only du-<stage>-* stacks (the SES identity ARN is a plain string).
import { CfnOutput, CustomResource, Duration, RemovalPolicy, Stack, type App, type Environment } from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as cr from 'aws-cdk-lib/custom-resources';
import type { ApiData } from '../../api/src/orders-public.ts';
import type { SeedBundle } from '../../api/src/products-seed.ts';
import { WINDSPORTS_EVENTS_TABLE } from '../../shared/src/windsports-events.ts';
import {
  ADMIN_ENTRY,
  API_ENTRY,
  LOCK_FILE,
  loadSeedData,
  PRODUCTS_ADMIN_ENTRY,
  PRODUCTS_SEED_ENTRY,
  PROJECT_ROOT,
  WINDSPORTS_ADMIN_ENTRY,
  writeDataModule,
} from './api-data.ts';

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
/**
 * Key prefixes products-admin may touch (AD-39): products, their log, the catalogue revision, and (Artikelgruppen)
 * the groups GROUP/<slug> with their log GROUPLOG#…; never ORDER#.
 */
export const PRODUCTS_KEY_PREFIXES = ['PRODUCT', 'PRODUCTLOG#*', 'CATALOG', 'GROUP', 'GROUPLOG#*'];
/** Key prefixes of the seed (AD-39, AD-40): as products-admin plus the markers SEED/products and SEED/groups. */
export const SEED_KEY_PREFIXES = ['PRODUCT', 'PRODUCTLOG#*', 'CATALOG', 'GROUP', 'GROUPLOG#*', 'SEED'];
/** Partitions the seed may query (Artikelgruppen: publishing reads the groups too). */
export const SEED_QUERY_PREFIXES = ['PRODUCT', 'GROUP'];
/** orders-public reads products only (AD-37). */
export const PUBLIC_PRODUCT_PREFIXES = ['PRODUCT'];
/** Version of the seed data (custom resource property); a higher one seeds again, without overwriting (AD-40). */
export const SEED_RESOURCE_VERSION = 1;
/**
 * Data migrations of the seed custom resource (Story 2.6, AD-40 extended). A new name changes the property
 * `migrations` and so triggers one Update of ProductsSeed, which runs every migration (each idempotent):
 * shipping-default-500 sets 500 Rappen shipping on every product record without shipping; groups-outdoor-initial
 * (Artikelgruppen) puts every product record without groups into the group outdoor, once.
 */
export const SEED_MIGRATIONS = ['shipping-default-500', 'groups-outdoor-initial'] as const;
/** Routes of products-admin (contract.yaml, Stories 2.4 and 2.5), each behind the JWT authorizer. */
export const PRODUCT_ROUTES: ReadonlyArray<{ path: string; method: apigwv2.HttpMethod }> = [
  { path: '/api/admin/products', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/products', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/products/{slug}/images', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/products/{slug}', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/products/{slug}', method: apigwv2.HttpMethod.PUT },
  { path: '/api/admin/products/{slug}', method: apigwv2.HttpMethod.DELETE },
  { path: '/api/admin/products/{slug}/history', method: apigwv2.HttpMethod.GET },
  // Artikelgruppen: groups and the group image, same Lambda and authorizer.
  { path: '/api/admin/groups', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/groups', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/groups/{slug}', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/groups/{slug}', method: apigwv2.HttpMethod.PUT },
  { path: '/api/admin/groups/{slug}', method: apigwv2.HttpMethod.DELETE },
  { path: '/api/admin/groups/{slug}/history', method: apigwv2.HttpMethod.GET },
  { path: '/api/admin/groups/{slug}/image', method: apigwv2.HttpMethod.POST },
  { path: '/api/admin/catalog/order', method: apigwv2.HttpMethod.PUT },
  { path: '/api/admin/catalog/publish', method: apigwv2.HttpMethod.POST },
];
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

/** Route of windsports-admin (Story 6.3, E06-REQ-34), behind the JWT authorizer; more specific than {proxy+}. */
export const WINDSPORTS_ROUTE: { path: string; method: apigwv2.HttpMethod } = { path: '/api/admin/windsports', method: apigwv2.HttpMethod.GET };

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
  /** Mail templates and QR image bundled into the Lambdas (api-data.ts). */
  readonly data: ApiData;
  /** Seed of the product records; defaults to content/products/ with the rules of the stage (api-data.ts). */
  readonly seed?: SeedBundle;
}

/** Shop bucket as the web stack imports it (AD-34): name and regional domain only, no reference cycle. */
export interface ShopBucketRef {
  readonly bucketName: string;
  readonly bucketRegionalDomainName: string;
}

export class ApiStage {
  readonly stack: Stack;
  readonly table: dynamodb.Table;
  readonly ordersPublic: nodejs.NodejsFunction;
  readonly ordersAdmin: nodejs.NodejsFunction;
  readonly productsAdmin: nodejs.NodejsFunction;
  readonly productsSeed: nodejs.NodejsFunction;
  readonly windsportsAdmin: nodejs.NodejsFunction;
  readonly bucket: s3.Bucket;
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
      description: `digitaluniverse ${stage}: order API (table, Lambdas orders-public, orders-admin, products-admin and windsports-admin, shop bucket, HTTP API, admin user pool)`,
    });

    // E04-REQ-19/61, D-3: orders are never deleted and never carry expireAt; only IDEMP# items (TTL 24 h)
    // and PRODUCTLOG# history entries (Story 2.4, +2 years) do.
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
        inject: [writeDataModule('__DU_API_DATA__', data)],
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
    // AD-37, Story 2.4: prices and status from the product records, read only (never Query, Scan or Delete).
    this.ordersPublic.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ProductsReadOnly',
        actions: ['dynamodb:GetItem', 'dynamodb:BatchGetItem'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': PUBLIC_PRODUCT_PREFIXES } },
      }),
    );
    this.ordersPublic.addEnvironment('WWW_RULES', String(stage === 'prod'));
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
        inject: [writeDataModule('__DU_API_DATA__', data)],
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

    // AD-34: private shop bucket for /data/shop/products.json and the product images; CloudFront of the
    // web stack reads data/shop/* with OAC (policy below, the web stack only imports name and domain).
    this.bucket = new s3.Bucket(this.stack, 'ShopBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      lifecycleRules: [{ id: 'expire-old-versions', noncurrentVersionExpiration: Duration.days(30) }],
      removalPolicy: RemovalPolicy.RETAIN,
      // Story 2.5, AD-36: the admin page posts image variants straight into the bucket (presigned POST); the
      // only CORS rule allows POST from the origin of the stage. The signed policy decides key, type and size.
      cors: [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: [siteUrl], allowedHeaders: ['*'], maxAge: 3000 }],
    });
    this.bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'CloudFrontReadShop',
        actions: ['s3:GetObject'],
        principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
        resources: [this.bucket.arnForObjects('data/shop/*')],
        conditions: {
          StringEquals: { 'AWS:SourceAccount': this.stack.account },
          ArnLike: { 'AWS:SourceArn': `arn:${this.stack.partition}:cloudfront::${this.stack.account}:distribution/*` },
        },
      }),
    );

    // AD-39: products-admin changes product records and the shop bucket only; never Scan, never ORDER#.
    const wwwRules = String(stage === 'prod');
    const productsFunctionName = `du-${stage}-products-admin`;
    this.productsAdmin = new nodejs.NodejsFunction(this.stack, 'ProductsAdmin', {
      functionName: productsFunctionName,
      description: 'GET/PUT/DELETE /api/admin/products*, /api/admin/catalog/* (contract.yaml, Story 2.4)',
      entry: PRODUCTS_ADMIN_ENTRY,
      handler: 'handler',
      projectRoot: PROJECT_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(10),
      logGroup: new logs.LogGroup(this.stack, 'ProductsAdminLogs', {
        logGroupName: `/aws/lambda/${productsFunctionName}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: { TABLE_NAME: this.table.tableName, BUCKET_NAME: this.bucket.bucketName, WWW_RULES: wwwRules },
      bundling: { format: nodejs.OutputFormat.CJS, minify: true, sourceMap: false, bundleAwsSDK: true },
    });
    this.productsAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ProductsTable',
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:ConditionCheckItem', 'dynamodb:Query'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': PRODUCTS_KEY_PREFIXES } },
      }),
    );
    // Story 2.5: a presigned POST is signed with this role, so s3:PutObject on data/shop/* also covers the
    // uploads (key fixed to data/shop/img/<slug>/<id>-<variant>.<ext> by the policy); s3:GetObject reads the first
    // bytes of an upload to check it. No new right.
    this.productsAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ShopObjects',
        actions: ['s3:PutObject', 's3:GetObject'],
        resources: [this.bucket.arnForObjects('data/shop/*')],
      }),
    );
    this.productsAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ShopImagesDelete',
        actions: ['s3:DeleteObject'],
        resources: [this.bucket.arnForObjects('data/shop/img/*')],
      }),
    );
    this.productsAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ShopImagesList',
        actions: ['s3:ListBucket'],
        resources: [this.bucket.bucketArn],
        conditions: { StringLike: { 's3:prefix': ['data/shop/img/*'] } },
      }),
    );

    // AD-40: one-time seed from content/products/ (bundled), never overwriting; Delete does nothing.
    const seedFunctionName = `du-${stage}-products-seed`;
    this.productsSeed = new nodejs.NodejsFunction(this.stack, 'ProductsSeedFunction', {
      functionName: seedFunctionName,
      description: 'Custom resource ProductsSeed: product records from content/products/ once (AD-40)',
      entry: PRODUCTS_SEED_ENTRY,
      handler: 'handler',
      projectRoot: PROJECT_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(60),
      logGroup: new logs.LogGroup(this.stack, 'ProductsSeedLogs', {
        logGroupName: `/aws/lambda/${seedFunctionName}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: { TABLE_NAME: this.table.tableName, BUCKET_NAME: this.bucket.bucketName },
      bundling: {
        format: nodejs.OutputFormat.CJS,
        minify: true,
        sourceMap: false,
        bundleAwsSDK: true,
        inject: [writeDataModule('__DU_SEED_DATA__', props.seed ?? loadSeedData({ wwwRules: stage === 'prod' }))],
      },
    });
    this.productsSeed.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'SeedTable',
        actions: ['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:UpdateItem'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': SEED_KEY_PREFIXES } },
      }),
    );
    this.productsSeed.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'SeedListProducts',
        actions: ['dynamodb:Query'],
        resources: [this.table.tableArn],
        conditions: { 'ForAllValues:StringLike': { 'dynamodb:LeadingKeys': SEED_QUERY_PREFIXES } },
      }),
    );
    this.productsSeed.addToRolePolicy(
      new iam.PolicyStatement({ sid: 'SeedShopObjects', actions: ['s3:PutObject'], resources: [this.bucket.arnForObjects('data/shop/*')] }),
    );
    const providerName = `du-${stage}-products-seed-provider`;
    const seedProvider = new cr.Provider(this.stack, 'ProductsSeedProvider', {
      onEventHandler: this.productsSeed,
      providerFunctionName: providerName,
      logGroup: new logs.LogGroup(this.stack, 'ProductsSeedProviderLogs', {
        logGroupName: `/aws/lambda/${providerName}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    const seed = new CustomResource(this.stack, 'ProductsSeed', {
      serviceToken: seedProvider.serviceToken,
      resourceType: 'Custom::ProductsSeed',
      properties: { seedVersion: SEED_RESOURCE_VERSION, migrations: [...SEED_MIGRATIONS] },
    });
    seed.node.addDependency(this.table, this.bucket);

    // Story 6.3, AD-44: windsports-admin reads windsports-events with Scan and Query only; no right on the
    // order table or the shop bucket. The table belongs to the stack windsports-backend; it is referenced by
    // its ARN from the name (shared/src/windsports-events.ts), never imported or changed (AD-11, E06-REQ-33).
    const windsportsFunctionName = `du-${stage}-windsports-admin`;
    this.windsportsAdmin = new nodejs.NodejsFunction(this.stack, 'WindsportsAdmin', {
      functionName: windsportsFunctionName,
      description: 'GET /api/admin/windsports: counts and map points of windsports-events (Story 6.3)',
      entry: WINDSPORTS_ADMIN_ENTRY,
      handler: 'handler',
      projectRoot: PROJECT_ROOT,
      depsLockFilePath: LOCK_FILE,
      runtime: lambda.Runtime.NODEJS_26_X,
      architecture: lambda.Architecture.ARM_64,
      // One Scan of ~33'000 items per call plus the border data of country-coder: 512 MB, 10 s.
      memorySize: 512,
      timeout: Duration.seconds(10),
      logGroup: new logs.LogGroup(this.stack, 'WindsportsAdminLogs', {
        logGroupName: `/aws/lambda/${windsportsFunctionName}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
      environment: { WINDSPORTS_TABLE: WINDSPORTS_EVENTS_TABLE },
      bundling: { format: nodejs.OutputFormat.CJS, minify: true, sourceMap: false, bundleAwsSDK: true },
    });
    this.windsportsAdmin.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ReadWindsportsEvents',
        actions: ['dynamodb:Scan', 'dynamodb:Query'],
        resources: [`arn:aws:dynamodb:${this.stack.region}:${this.stack.account}:table/${WINDSPORTS_EVENTS_TABLE}`],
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
    // Story 2.4, E04-REQ-79: product routes go to products-admin, behind the same authorizer; API Gateway
    // prefers them over {proxy+} (more specific path).
    const productsIntegration = new HttpLambdaIntegration('ProductsAdminIntegration', this.productsAdmin);
    for (const route of PRODUCT_ROUTES) {
      this.httpApi.addRoutes({ path: route.path, methods: [route.method], integration: productsIntegration, authorizer });
    }
    for (const route of ADMIN_ROUTES) {
      this.httpApi.addRoutes({ path: route.path, methods: [route.method], integration: adminIntegration, authorizer });
    }
    // Story 6.3, E06-REQ-34/35: the Windsports report behind the same authorizer (401 from API Gateway without JWT).
    this.httpApi.addRoutes({
      path: WINDSPORTS_ROUTE.path,
      methods: [WINDSPORTS_ROUTE.method],
      integration: new HttpLambdaIntegration('WindsportsAdminIntegration', this.windsportsAdmin),
      authorizer,
    });

    new CfnOutput(this.stack, 'ApiEndpoint', { value: this.httpApi.apiEndpoint });
    new CfnOutput(this.stack, 'OrdersTableName', { value: this.table.tableName });
    new CfnOutput(this.stack, 'AdminUserPoolId', { value: this.userPool.userPoolId, description: 'User pool of the admin: create the operator here (README)' });
    new CfnOutput(this.stack, 'AdminLoginDomain', { value: this.userPoolDomain.baseUrl() });
    new CfnOutput(this.stack, 'ShopBucketName', { value: this.bucket.bucketName });
  }

  /** The shop bucket for the behavior /data/shop/* of the web stack (AD-34). */
  get shopBucket(): ShopBucketRef {
    return { bucketName: this.bucket.bucketName, bucketRegionalDomainName: this.bucket.bucketRegionalDomainName };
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
