import { Annotations, CfnOutput, Duration, RemovalPolicy, Stack, type App, type Environment } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { fileURLToPath } from 'node:url';
import type { AdminConfig, ShopBucketRef } from './api-stage.ts';
import { WindsportsStatsJob, type WindsportsStatsSource } from './windsports-stats.ts';

export const LANG_REDIRECT_FUNCTION_FILE = fileURLToPath(new URL('../functions/lang-redirect.js', import.meta.url));

/** CloudFront access logs are kept 13 months (operator decision 2026-12-24). */
export const ACCESS_LOG_RETENTION_DAYS = 395;

export interface WebStageProps {
  /** Stage name, e.g. "test". Stacks are named du-<stage>-cert and du-<stage>-web. */
  readonly stage: string;
  /** Public host name, e.g. "test.digitaluniverse.ch". DNS stays at Hoststar (no Route 53). */
  readonly domainName: string;
  /**
   * Name on the certificate. A wildcard (*.digitaluniverse.ch) keeps the ACM validation record
   * at _<hash>.digitaluniverse.ch: Hoststar refuses a CNAME on a host that has records below it.
   */
  readonly certificateDomainName: string;
  /** Account (and main region) for the web stack; the certificate stack goes to us-east-1. */
  readonly env: Required<Environment>;
  /** Tags of both stacks (AD-11). */
  readonly tags: Record<string, string>;
  /** Directory with the built site (site/dist). */
  readonly siteDir: string;
  /**
   * Host name of the HTTP API of the stage (du-<stage>-api, AD-16): CloudFront forwards /api/* to it,
   * uncached, with every viewer header except Host.
   */
  readonly apiDomainName?: string;
  /**
   * Values of the admin page (user pool, client, login domain), written as /admin/config.json next to the
   * site (AD-21). Without it the page shows «Konfiguration fehlt».
   */
  readonly adminConfig?: AdminConfig;
  /**
   * Shop bucket of du-<stage>-api (AD-34, Story 2.4): /data/shop/* (public catalogue, product images) comes
   * from there with OAC. Its bucket policy lives in the API stack, so this stack only imports name and domain.
   */
  readonly shopBucket?: ShopBucketRef;
  /** Raw data of the Windsports app, read by the usage-figures job only: daten.csv (AD-24) or windsports-events (AD-44). */
  readonly windsportsSource: WindsportsStatsSource;
  /** Address of the alarm e-mails of the usage-figures job (AD-30). */
  readonly alarmEmail: string;
}

/**
 * One stage of the website: a certificate stack in us-east-1 (CloudFront needs it there)
 * and a web stack in the main region. Used for test (test.digitaluniverse.ch) and prod (www.digitaluniverse.ch).
 */
export class WebStage {
  readonly certStack: Stack;
  readonly webStack: Stack;
  readonly distribution: cloudfront.Distribution;
  readonly logBucket: s3.Bucket;
  readonly dataBucket: s3.Bucket;
  readonly statsJob: WindsportsStatsJob;

  constructor(app: App, props: WebStageProps) {
    const { stage, domainName, certificateDomainName, env, tags, siteDir, windsportsSource, alarmEmail } = props;

    const certStackName = `du-${stage}-cert`;
    this.certStack = new Stack(app, certStackName, {
      stackName: certStackName,
      env: { account: env.account, region: 'us-east-1' },
      tags,
      crossRegionReferences: true,
      description: `digitaluniverse ${stage}: TLS certificate for ${domainName}`,
    });
    // DNS validation without a hosted zone: CloudFormation waits until the operator has
    // added the validation CNAME at Hoststar.
    const certificate = new acm.Certificate(this.certStack, 'WildcardCertificate', {
      domainName: certificateDomainName,
      validation: acm.CertificateValidation.fromDns(),
      certificateName: `du-${stage}`,
    });

    const webStackName = `du-${stage}-web`;
    this.webStack = new Stack(app, webStackName, {
      stackName: webStackName,
      env,
      tags,
      crossRegionReferences: true,
      description: `digitaluniverse ${stage}: static site behind CloudFront at ${domainName}`,
    });

    const siteBucket = new s3.Bucket(this.webStack, 'SiteBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // AD-25: usage figures in a bucket of their own, so the site deploy (prune) never deletes them
    // and the job gets no right on the pages. Versions keep earlier files 30 days for a rollback.
    this.dataBucket = new s3.Bucket(this.webStack, 'DataBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ id: 'expire-noncurrent-versions', noncurrentVersionExpiration: Duration.days(30) }],
    });

    // Standard CloudFront logging writes with ACLs, so the log bucket needs ObjectWriter/
    // BucketOwnerPreferred ownership. Logs are the only visitor measurement (AD-12, OKR-4).
    this.logBucket = new s3.Bucket(this.webStack, 'AccessLogBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_PREFERRED,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ id: 'expire-access-logs', expiration: Duration.days(ACCESS_LOG_RETENTION_DAYS) }],
    });

    const langRedirect = new cloudfront.Function(this.webStack, 'LangRedirect', {
      functionName: `du-${stage}-lang-redirect`,
      comment: 'Language redirect and directory index (AD-3)',
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromFile({ filePath: LANG_REDIRECT_FUNCTION_FILE }),
    });

    const notFound = (httpStatus: number): cloudfront.ErrorResponse => ({
      httpStatus,
      responseHttpStatus: 404,
      responsePagePath: '/404.html',
      ttl: Duration.minutes(5),
    });

    const shopBucket = props.shopBucket
      ? s3.Bucket.fromBucketAttributes(this.webStack, 'ShopBucket', {
          bucketName: props.shopBucket.bucketName,
          bucketRegionalDomainName: props.shopBucket.bucketRegionalDomainName,
        })
      : undefined;
    if (shopBucket) {
      // The policy for this distribution is in du-<stage>-api (any distribution of this account), on purpose.
      Annotations.of(this.webStack).acknowledgeWarning('@aws-cdk/aws-cloudfront-origins:updateImportedBucketPolicyOac', 'bucket policy of the shop bucket is in du-<stage>-api (AD-34)');
    }

    this.distribution = new cloudfront.Distribution(this.webStack, 'Distribution', {
      comment: `du-${stage}`,
      domainNames: [domainName],
      certificate: acm.Certificate.fromCertificateArn(this.webStack, 'ImportedCertificate', certificate.certificateArn),
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [{ function: langRedirect, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      // AD-25, E02-REQ-29: /data/* from the DataBucket, without the language function.
      // AD-4, AD-16: the order API under the same domain (no CORS); no cache, no language redirect.
      additionalBehaviors: {
        // AD-34, Story 2.4: catalogue and product images from the shop bucket, before /data/*; the files carry
        // Cache-Control max-age=0, must-revalidate, so a change shows within seconds.
        ...(shopBucket
          ? {
              '/data/shop/*': {
                origin: origins.S3BucketOrigin.withOriginAccessControl(shopBucket),
                viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
                cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
              },
            }
          : {}),
        '/data/*': {
          origin: origins.S3BucketOrigin.withOriginAccessControl(this.dataBucket),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
          cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        },
        ...(props.apiDomainName
          ? {
              // AD-21, E04-REQ-25: the admin routes before /api/*. A GET forwards the Authorization header
              // only when it is part of the cache key; the API answers no-store, so nothing is cached.
              '/api/admin/*': {
                origin: new origins.HttpOrigin(props.apiDomainName, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }),
                viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
                allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
                cachePolicy: new cloudfront.CachePolicy(this.webStack, 'AdminApiCachePolicy', {
                  cachePolicyName: `du-${stage}-admin-api`,
                  comment: 'Admin API: Authorization in the cache key so it reaches the origin; answers are no-store',
                  defaultTtl: Duration.seconds(0),
                  minTtl: Duration.seconds(0),
                  maxTtl: Duration.seconds(1),
                  headerBehavior: cloudfront.CacheHeaderBehavior.allowList('Authorization'),
                  queryStringBehavior: cloudfront.CacheQueryStringBehavior.none(),
                  cookieBehavior: cloudfront.CacheCookieBehavior.none(),
                }),
                originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
              },
              '/api/*': {
                origin: new origins.HttpOrigin(props.apiDomainName, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }),
                viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
                allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
                cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
                originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
              },
            }
          : {}),
      },
      // Private bucket with OAC answers 403 for missing keys; both become the 404 page.
      errorResponses: [notFound(403), notFound(404)],
      enableLogging: true,
      logBucket: this.logBucket,
      logFilePrefix: 'cloudfront/',
      logIncludesCookies: false,
    });

    new s3deploy.BucketDeployment(this.webStack, 'DeploySite', {
      sources: [
        s3deploy.Source.asset(siteDir),
        ...(props.adminConfig ? [s3deploy.Source.jsonData('admin/config.json', props.adminConfig)] : []),
      ],
      destinationBucket: siteBucket,
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });

    // E02 Story 3.2: daily usage figures of Windsports into the DataBucket (AD-24 to AD-30).
    this.statsJob = new WindsportsStatsJob(this.webStack, 'WindsportsStats', {
      stage,
      dataBucket: this.dataBucket,
      source: windsportsSource,
      alarmEmail,
    });

    new CfnOutput(this.webStack, 'DistributionDomainName', {
      value: this.distribution.distributionDomainName,
      description: `CNAME target for ${domainName} (set at Hoststar)`,
    });
    new CfnOutput(this.webStack, 'AccessLogBucketName', { value: this.logBucket.bucketName });
    new CfnOutput(this.webStack, 'SiteBucketName', { value: siteBucket.bucketName });
    new CfnOutput(this.webStack, 'DataBucketName', { value: this.dataBucket.bucketName });
  }
}
