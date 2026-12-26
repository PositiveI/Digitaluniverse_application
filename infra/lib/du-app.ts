import { Tags, type App } from 'aws-cdk-lib';
import { WINDSPORTS_EVENTS_TABLE } from '../../shared/src/windsports-events.ts';
import type { ApiData } from '../../api/src/orders-public.ts';
import { formatBlocker, releaseBlockers } from '../../shared/src/release-check.ts';
import { CATALOG_FILE, CONTENT_DIR, loadApiData } from './api-data.ts';
import { ApiStage, MAIL_DOMAIN } from './api-stage.ts';
import { SharedStack } from './shared-stack.ts';
import { WebStage } from './web-stage.ts';
import { WindsportsBackendStack } from './windsports-backend.ts';
import { WINDSPORTS_RAW } from './windsports-raw.ts';
import type { WindsportsStatsSource } from './windsports-stats.ts';

export const ACCOUNT = '386691060292';
export const REGION = 'eu-central-1';
export const BOOTSTRAP_QUALIFIER = 'du';
/** Tags of every stack (also set as CloudFormation stack tags) and resource. */
export const PROJECT_TAGS = { project: 'digitaluniverse' };
/** Operator mailbox for the cost budget and the alarms (E01-REQ-16, AD-30). */
export const OPERATOR_EMAIL = 'info@digitaluniverse.ch';
/** Raw data of the Windsports app; the bucket name lives only in windsports-raw.ts (re-exported here). */
export { WINDSPORTS_RAW };
/** Tags of the stack windsports-backend and its resources (E06-REQ-10): never project=digitaluniverse. */
export const WINDSPORTS_TAGS = { project: 'windsports' };

/**
 * Switch of the usage-figures job (Story 6.2): raw data from «csv» (daten.csv, AD-24) or «table»
 * (windsports-events, AD-44). It switches source and rights of du-test-web and du-prod-web together.
 * Stays «csv» until windsports-backend is deployed, daten.csv imported and the comparison shows
 * deviation 0 (docs/windsports-umstellung.md, Schritt 7). Way back: set it to «csv» again.
 */
export const WINDSPORTS_STATS_SOURCE: 'csv' | 'table' = 'table';

/** Source of the job for a switch value; the table name comes only from shared/src/windsports-events.ts. */
export function windsportsStatsSource(kind: 'csv' | 'table'): WindsportsStatsSource {
  return kind === 'table' ? { kind: 'table', tableName: WINDSPORTS_EVENTS_TABLE } : { kind: 'csv', raw: WINDSPORTS_RAW };
}

export interface DuAppOptions {
  /** Directory with the built site. */
  readonly siteDir: string;
  /**
   * True when this run deploys prod (deploy-prod.yml sets DU_STAGE=prod on the job): the synth then
   * refuses while a release blocker is left (Story 2.3 «Release-Sperre», same rules as check:release).
   * False for test deploys and local synth, because `cdk deploy 'du-test-*'` synthesises the whole app.
   */
  readonly prodRelease?: boolean;
  /** content/ directory checked by the release gate; defaults to the repository's content/. */
  readonly contentDir?: string;
  /** Catalogue the site was built with (Story 2.4), checked by the release gate; defaults to site/.build/catalog.json. */
  readonly catalogFile?: string;
  /** Data bundled into the order API; defaults to the files in content/ (api-data.ts). */
  readonly apiData?: ApiData;
  /** Source of the usage-figures job; defaults to WINDSPORTS_STATS_SOURCE. For tests of both modes. */
  readonly windsportsStatsSource?: 'csv' | 'table';
}

/**
 * Story 2.3 «Release-Sperre» (replaces the shop lock of AD-23), Story 2.4: throws and lists every release
 * blocker (PLATZHALTER in the site build, in content/shop.json or the Twint QR; build catalogue missing or
 * listing a product that may not be listed on www).
 * The same rules as `npm run check:release -w site` (shared/src/release-check.ts).
 */
export function assertReleaseReady(siteDir: string, contentDir: string = CONTENT_DIR, catalogFile: string = CATALOG_FILE): void {
  const blockers = releaseBlockers(siteDir, contentDir, catalogFile);
  if (blockers.length > 0) {
    throw new Error(
      `Prod release blocked: ${blockers.length} release blocker(s):\n${blockers.map((b) => `  - ${formatBlocker(b, siteDir, catalogFile)}`).join('\n')}\n` +
        'Deliver the missing data and remove the markers (README «Release to www»).',
    );
  }
}

/**
 * All stacks of the project (AD-11): names start with du-, everything tagged project=digitaluniverse.
 * Exception (E06, AD-42): the stack windsports-backend of the Windsports app, tagged project=windsports only.
 */
export function buildDuApp(app: App, options: DuAppOptions) {
  for (const [key, value] of Object.entries(PROJECT_TAGS)) Tags.of(app).add(key, value);
  const env = { account: ACCOUNT, region: REGION };
  const windsportsSource = windsportsStatsSource(options.windsportsStatsSource ?? WINDSPORTS_STATS_SOURCE);

  const shared = new SharedStack(app, 'du-shared', {
    stackName: 'du-shared',
    env,
    tags: PROJECT_TAGS,
    description: 'digitaluniverse: GitHub OIDC deploy role, cost budget and SES domain identity',
    // GitHub sends immutable subjects (owner@id/repo@id), see repos/{repo}/actions/oidc/customization/sub.
    githubRepo: 'PositiveI@39872538/Digitaluniverse_application@1510179680',
    githubRefs: ['refs/heads/main', 'refs/tags/v*'],
    bootstrapQualifier: BOOTSTRAP_QUALIFIER,
    budgetUsd: 5,
    budgetEmail: OPERATOR_EMAIL,
    mailDomain: MAIL_DOMAIN,
  });

  // AD-16: one order API per stage, built before the web stack that forwards /api/* to it.
  const apiData = options.apiData ?? loadApiData();
  const testApi = new ApiStage(app, { stage: 'test', siteUrl: 'https://test.digitaluniverse.ch', env, tags: PROJECT_TAGS, data: apiData });

  const test = new WebStage(app, {
    stage: 'test',
    domainName: 'test.digitaluniverse.ch',
    certificateDomainName: '*.digitaluniverse.ch',
    env,
    tags: PROJECT_TAGS,
    siteDir: options.siteDir,
    apiDomainName: testApi.apiDomainName,
    adminConfig: testApi.adminConfig,
    shopBucket: testApi.shopBucket,
    // D-5: the usage-figures job runs on test too, with the same source.
    windsportsSource,
    alarmEmail: OPERATOR_EMAIL,
  });

  if (options.prodRelease) assertReleaseReady(options.siteDir, options.contentDir, options.catalogFile);

  // E01-REQ-13, E04-REQ-37: production at www, deployed by release tags v* (.github/workflows/deploy-prod.yml)
  // with shop, API (/api/*) and admin (/api/admin/*, /admin/config.json) once no release blocker is left.
  // Own certificate stack with the same wildcard name: ACM validates it with the CNAME that is
  // already at Hoststar, and the stages stay independent of each other.
  const prodApi = new ApiStage(app, { stage: 'prod', siteUrl: 'https://www.digitaluniverse.ch', env, tags: PROJECT_TAGS, data: apiData });
  const prod = new WebStage(app, {
    stage: 'prod',
    domainName: 'www.digitaluniverse.ch',
    certificateDomainName: '*.digitaluniverse.ch',
    env,
    tags: PROJECT_TAGS,
    siteDir: options.siteDir,
    apiDomainName: prodApi.apiDomainName,
    adminConfig: prodApi.adminConfig,
    shopBucket: prodApi.shopBucket,
    windsportsSource,
    alarmEmail: OPERATOR_EMAIL,
  });

  // E06 (AD-42, Story 6.1): own stack of the Windsports app with the raw-data table and windsports-ingest.
  // No stage: test and prod read the same table (D-5). Deployed by deploy-test.yml after du-test-*.
  const windsports = new WindsportsBackendStack(app, 'windsports-backend', {
    stackName: 'windsports-backend',
    env,
    tags: WINDSPORTS_TAGS,
    description: 'Windsports app: raw-data table windsports-events and Lambda windsports-ingest (E06, AD-42)',
    raw: WINDSPORTS_RAW,
  });

  return { shared, test, prod, testApi, prodApi, windsports };
}
