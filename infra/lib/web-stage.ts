import { CfnOutput, Duration, RemovalPolicy, Stack, type App, type Environment } from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import { fileURLToPath } from 'node:url';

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

  constructor(app: App, props: WebStageProps) {
    const { stage, domainName, certificateDomainName, env, tags, siteDir } = props;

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
      // AD-4, AD-16: the order API under the same domain (no CORS); no cache, no language redirect.
      additionalBehaviors: props.apiDomainName
        ? {
            '/api/*': {
              origin: new origins.HttpOrigin(props.apiDomainName, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }),
              viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
              allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
              cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
              originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
            },
          }
        : undefined,
      // Private bucket with OAC answers 403 for missing keys; both become the 404 page.
      errorResponses: [notFound(403), notFound(404)],
      enableLogging: true,
      logBucket: this.logBucket,
      logFilePrefix: 'cloudfront/',
      logIncludesCookies: false,
    });

    new s3deploy.BucketDeployment(this.webStack, 'DeploySite', {
      sources: [s3deploy.Source.asset(siteDir)],
      destinationBucket: siteBucket,
      distribution: this.distribution,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });

    new CfnOutput(this.webStack, 'DistributionDomainName', {
      value: this.distribution.distributionDomainName,
      description: `CNAME target for ${domainName} (set at Hoststar)`,
    });
    new CfnOutput(this.webStack, 'AccessLogBucketName', { value: this.logBucket.bucketName });
    new CfnOutput(this.webStack, 'SiteBucketName', { value: siteBucket.bucketName });
  }
}
