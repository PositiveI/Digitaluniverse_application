import { Tags, type App } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SharedStack } from './shared-stack.ts';
import { WebStage } from './web-stage.ts';

export const ACCOUNT = '386691060292';
export const REGION = 'eu-central-1';
export const BOOTSTRAP_QUALIFIER = 'du';
/** Tags of every stack (also set as CloudFormation stack tags) and resource. */
export const PROJECT_TAGS = { project: 'digitaluniverse' };
/** Operator mailbox for the cost budget and the alarms (E01-REQ-16, AD-30). */
export const OPERATOR_EMAIL = 'info@digitaluniverse.ch';
/**
 * Raw data of the Windsports app (arch-epic E02, Spike S3): one CSV in the app's bucket in this
 * account, not managed here. The usage-figures job may only GetObject this object (AD-24).
 * The bucket name lives only here; do not repeat it in tickets, plans or logs.
 */
export const WINDSPORTS_RAW = { bucketName: 'windsports', key: 'daten.csv' } as const;

export interface DuAppOptions {
  /** Directory with the built site. */
  readonly siteDir: string;
  /**
   * True when this run deploys prod (deploy-prod.yml sets DU_STAGE=prod on the job): the prod stage
   * then refuses a site build that contains shop pages (E04 Decision prod). False for test deploys
   * and local synth, because `cdk deploy 'du-test-*'` synthesises the whole app, prod included.
   */
  readonly prodRelease?: boolean;
}

/** E04 Decision prod: throws when the site build contains shop pages (no shop on www until Story 2.3). */
export function assertNoShopPages(siteDir: string): void {
  const found = ['de', 'en'].map((lang) => join(siteDir, lang, 'shop')).filter((dir) => existsSync(dir));
  if (found.length > 0) {
    throw new Error(
      `Prod release blocked: the site build contains shop pages (${found.join(', ')}). ` +
        'Build the site with DU_STAGE=prod (no shop on www until Story 2.3).',
    );
  }
}

/** All stacks of the project (AD-11): names start with du-, everything tagged project=digitaluniverse. */
export function buildDuApp(app: App, options: DuAppOptions) {
  for (const [key, value] of Object.entries(PROJECT_TAGS)) Tags.of(app).add(key, value);
  const env = { account: ACCOUNT, region: REGION };

  const shared = new SharedStack(app, 'du-shared', {
    stackName: 'du-shared',
    env,
    tags: PROJECT_TAGS,
    description: 'digitaluniverse: GitHub OIDC deploy role and cost budget',
    // GitHub sends immutable subjects (owner@id/repo@id), see repos/{repo}/actions/oidc/customization/sub.
    githubRepo: 'PositiveI@39872538/Digitaluniverse_application@1510179680',
    githubRefs: ['refs/heads/main', 'refs/tags/v*'],
    bootstrapQualifier: BOOTSTRAP_QUALIFIER,
    budgetUsd: 5,
    budgetEmail: OPERATOR_EMAIL,
  });

  const test = new WebStage(app, {
    stage: 'test',
    domainName: 'test.digitaluniverse.ch',
    certificateDomainName: '*.digitaluniverse.ch',
    env,
    tags: PROJECT_TAGS,
    siteDir: options.siteDir,
    // D-5: the usage-figures job runs on test too, with the same source.
    windsportsRaw: WINDSPORTS_RAW,
    alarmEmail: OPERATOR_EMAIL,
  });

  if (options.prodRelease) assertNoShopPages(options.siteDir);

  // E01-REQ-13: production at www, deployed by release tags v* (.github/workflows/deploy-prod.yml).
  // Own certificate stack with the same wildcard name: ACM validates it with the CNAME that is
  // already at Hoststar, and the stages stay independent of each other.
  const prod = new WebStage(app, {
    stage: 'prod',
    domainName: 'www.digitaluniverse.ch',
    certificateDomainName: '*.digitaluniverse.ch',
    env,
    tags: PROJECT_TAGS,
    siteDir: options.siteDir,
    windsportsRaw: WINDSPORTS_RAW,
    alarmEmail: OPERATOR_EMAIL,
  });

  return { shared, test, prod };
}
