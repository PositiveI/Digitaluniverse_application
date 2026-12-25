import { Tags, type App } from 'aws-cdk-lib';
import { SharedStack } from './shared-stack.ts';
import { WebStage } from './web-stage.ts';

export const ACCOUNT = '386691060292';
export const REGION = 'eu-central-1';
export const BOOTSTRAP_QUALIFIER = 'du';
/** Tags of every stack (also set as CloudFormation stack tags) and resource. */
export const PROJECT_TAGS = { project: 'digitaluniverse' };

export interface DuAppOptions {
  /** Directory with the built site. */
  readonly siteDir: string;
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
    budgetEmail: 'info@digitaluniverse.ch',
  });

  const test = new WebStage(app, {
    stage: 'test',
    domainName: 'test.digitaluniverse.ch',
    certificateDomainName: '*.digitaluniverse.ch',
    env,
    tags: PROJECT_TAGS,
    siteDir: options.siteDir,
  });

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
  });

  return { shared, test, prod };
}
