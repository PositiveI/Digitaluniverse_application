// E01-REQ-12 / E01-REQ-17: the test deploy runs on push to main, logs in via OIDC, no stored keys.
// E01-REQ-13: the prod deploy runs on tags v* only, checks for placeholders before the login and
// deploys only the du-prod stacks.
// E04: the prod job sets DU_STAGE=prod (marks the build as prod and arms the CDK prod guard). Since
// Story 2.3 the prod build contains the shop; the release gate (check:release, CDK guard) keeps www
// closed while a release blocker is left. The test job still tests the prod variant in its own step.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type Step = { name?: string; run?: string; uses?: string; with?: Record<string, string>; env?: Record<string, string>; 'working-directory'?: string };

function load(name: string) {
  const text = readFileSync(fileURLToPath(new URL(`../../.github/workflows/${name}`, import.meta.url)), 'utf8');
  const workflow = parse(text);
  const steps: Step[] = workflow.jobs.deploy.steps;
  const runs = steps.map((s) => s.run ?? s.uses ?? '');
  const index = (needle: string) => runs.findIndex((r) => r.includes(needle));
  return { text, workflow, steps, runs, index };
}

describe('deploy-test workflow', () => {
  const { text, workflow, steps, runs, index } = load('deploy-test.yml');

  it('runs on push to main, or started by hand (workflow_dispatch, DU_EA_TEST)', () => {
    // A manual start on another branch cannot log in: the role trusts refs/heads/main only.
    expect(workflow.on).toEqual({ push: { branches: ['main'] }, workflow_dispatch: null });
  });

  it('may request an OIDC token', () => {
    expect(workflow.permissions).toEqual({ 'id-token': 'write', contents: 'read' });
  });

  it('uses no stored AWS keys and no GitHub environment (would change the OIDC subject)', () => {
    expect(text).not.toMatch(/aws-access-key-id|aws-secret-access-key|AWS_ACCESS_KEY_ID|secrets\./i);
    expect(workflow.jobs.deploy.environment).toBeUndefined();
  });

  const stage = (s: Step) => s.env?.DU_STAGE?.trim().toLowerCase();
  const prodTest = steps.findIndex((s) => s.run?.trim() === 'npm test' && stage(s) === 'prod');
  // The deployed build is the npm test step without DU_STAGE and without its own DU_EA: it uses the job's
  // DU_EA (repository variable DU_EA_TEST). The step with DU_EA=off only checks the build without EA.
  const testBuild = steps.findIndex((s) => s.run?.trim() === 'npm test' && stage(s) === undefined && s.env?.DU_EA === undefined);
  const eaOffTest = steps.findIndex((s) => s.run?.trim() === 'npm test' && String(s.env?.DU_EA ?? '') === 'off');

  it('switch DU_EA: the job reads DU_EA_TEST, the prod check DU_EA_PROD, and one run checks DU_EA=off before the deployed build', () => {
    expect(workflow.jobs.deploy.env?.DU_EA).toBe('${{ vars.DU_EA_TEST }}');
    expect(steps[prodTest]?.env?.DU_EA).toBe('${{ vars.DU_EA_PROD }}');
    expect(eaOffTest).toBeGreaterThan(index('npm ci'));
    expect(testBuild).toBeGreaterThan(eaOffTest);
  });

  it('deploys the build with the shop: the job does not set DU_STAGE=prod (E04)', () => {
    expect(String(workflow.jobs.deploy.env?.DU_STAGE ?? '').trim().toLowerCase()).not.toBe('prod');
    // Only the prod check step sets DU_STAGE; the build that is deployed does not.
    for (const [i, s] of steps.entries()) if (i !== prodTest) expect(s.env?.DU_STAGE, s.name ?? s.run ?? s.uses).toBeUndefined();
  });

  it('E04: builds and tests the prod variant before the test build that is deployed', () => {
    expect(prodTest).toBeGreaterThan(index('npm ci'));
    expect(testBuild).toBeGreaterThan(prodTest);
    expect(index('configure-aws-credentials')).toBeGreaterThan(testBuild);
  });

  it('Story 2.4: only the deployed build reads the catalogue published on test; the prod check has no URL', () => {
    expect(steps[testBuild].env?.DU_CATALOG_URL).toBe('https://test.digitaluniverse.ch/data/shop/products.json');
    expect(steps[prodTest].env?.DU_CATALOG_URL).toBeUndefined();
    expect(workflow.jobs.deploy.env?.DU_CATALOG_URL).toBeUndefined();
    for (const [i, s] of steps.entries()) if (i !== testBuild) expect(s.env?.DU_CATALOG_URL, s.name ?? s.run ?? s.uses).toBeUndefined();
    expect(text).not.toContain('www.digitaluniverse.ch/data/shop');
  });

  it('tests, builds and deploys only the du-test stacks with the OIDC role', () => {
    expect(index('npm ci')).toBeGreaterThanOrEqual(0);
    expect(testBuild).toBeGreaterThan(index('npm ci'));
    expect(index('configure-aws-credentials')).toBeGreaterThan(testBuild);
    expect(index("cdk deploy 'du-test-*'")).toBeGreaterThan(index('configure-aws-credentials'));
    expect(runs.join('\n')).not.toContain('du-prod');
    const login = steps.find((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials'));
    expect(login?.with?.['role-to-assume']).toBe('arn:aws:iam::386691060292:role/du-github-deploy');
    expect(login?.with?.['aws-region']).toBe('eu-central-1');
  });

  it('E06-REQ-15: deploys the stack windsports-backend after du-test-*, with the same OIDC login', () => {
    const duTest = index("cdk deploy 'du-test-*'");
    const windsports = index('cdk deploy windsports-backend');
    expect(windsports).toBeGreaterThan(duTest);
    expect(steps[windsports]['working-directory']).toBe('infra');
    const deploys = runs.filter((r) => r.includes('cdk deploy'));
    expect(deploys).toHaveLength(2);
    // Exactly this stack, no pattern that could match more.
    expect(deploys[1].trim()).toBe('npx cdk deploy windsports-backend --require-approval never --progress events');
  });
});

describe('deploy-prod workflow (E01-REQ-13)', () => {
  const { text, workflow, steps, runs, index } = load('deploy-prod.yml');

  it('runs on tags v* only', () => {
    expect(workflow.on).toEqual({ push: { tags: ['v*'] } });
  });

  it('may request an OIDC token', () => {
    expect(workflow.permissions).toEqual({ 'id-token': 'write', contents: 'read' });
  });

  it('uses no stored AWS keys and no GitHub environment (would change the OIDC subject)', () => {
    expect(text).not.toMatch(/aws-access-key-id|aws-secret-access-key|AWS_ACCESS_KEY_ID|secrets\./i);
    expect(workflow.jobs.deploy.environment).toBeUndefined();
  });

  it('marks the build as prod: DU_STAGE=prod on the job (E04, Story 2.3 release gate)', () => {
    // The job-level value also arms the CDK prod guard (release blockers, infra/bin/app.ts).
    expect(workflow.jobs.deploy.env.DU_STAGE).toBe('prod');
    for (const step of steps) expect(step.env?.DU_STAGE).toBeUndefined();
  });

  it('switch DU_EA: www reads the repository variable DU_EA_PROD on the job, no step overrides it', () => {
    expect(workflow.jobs.deploy.env.DU_EA).toBe('${{ vars.DU_EA_PROD }}');
    for (const step of steps) expect(step.env?.DU_EA).toBeUndefined();
  });

  it('Story 2.4: the build reads the catalogue published on www, check:release checks it', () => {
    const build = steps.find((s) => s.run?.trim() === 'npm test');
    expect(build?.env?.DU_CATALOG_URL).toBe('https://www.digitaluniverse.ch/data/shop/products.json');
    expect(workflow.jobs.deploy.env?.DU_CATALOG_URL).toBeUndefined();
    expect(text).not.toContain('test.digitaluniverse.ch/data/shop');
  });

  it('typechecks, tests and runs check:release before the AWS login', () => {
    expect(index('npm ci')).toBeGreaterThanOrEqual(0);
    expect(index('npm run typecheck')).toBeGreaterThan(index('npm ci'));
    expect(index('npm test')).toBeGreaterThan(index('npm run typecheck'));
    expect(index('npm run check:release -w site')).toBeGreaterThan(index('npm test'));
    expect(index('configure-aws-credentials')).toBeGreaterThan(index('npm run check:release -w site'));
  });

  it('deploys only the du-prod stacks with the OIDC role, never du-test, du-shared or windsports-backend (E06-REQ-15)', () => {
    expect(index("cdk deploy 'du-prod-*'")).toBeGreaterThan(index('configure-aws-credentials'));
    const deploys = runs.filter((r) => r.includes('cdk deploy'));
    expect(deploys).toHaveLength(1);
    expect(deploys[0]).not.toMatch(/du-test|du-shared|windsports/);
    const login = steps.find((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials'));
    expect(login?.with?.['role-to-assume']).toBe('arn:aws:iam::386691060292:role/du-github-deploy');
    expect(login?.with?.['aws-region']).toBe('eu-central-1');
  });
});
