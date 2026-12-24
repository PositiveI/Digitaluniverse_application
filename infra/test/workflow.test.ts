// E01-REQ-12 / E01-REQ-17: the test deploy runs on push to main, logs in via OIDC, no stored keys.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

const file = fileURLToPath(new URL('../../.github/workflows/deploy-test.yml', import.meta.url));
const text = readFileSync(file, 'utf8');
const workflow = parse(text);

describe('deploy-test workflow', () => {
  it('runs on push to main only', () => {
    expect(workflow.on).toEqual({ push: { branches: ['main'] } });
  });

  it('may request an OIDC token', () => {
    expect(workflow.permissions).toEqual({ 'id-token': 'write', contents: 'read' });
  });

  it('uses no stored AWS keys and no GitHub environment (would change the OIDC subject)', () => {
    expect(text).not.toMatch(/aws-access-key-id|aws-secret-access-key|AWS_ACCESS_KEY_ID|secrets\./i);
    expect(workflow.jobs.deploy.environment).toBeUndefined();
  });

  it('tests, builds and deploys only the du-test stacks with the OIDC role', () => {
    const steps: Array<{ run?: string; uses?: string; with?: Record<string, string> }> = workflow.jobs.deploy.steps;
    const runs = steps.map((s) => s.run ?? s.uses ?? '');
    const index = (needle: string) => runs.findIndex((r) => r.includes(needle));
    expect(index('npm ci')).toBeGreaterThanOrEqual(0);
    expect(index('npm test')).toBeGreaterThan(index('npm ci'));
    expect(index('configure-aws-credentials')).toBeGreaterThan(index('npm test'));
    expect(index("cdk deploy 'du-test-*'")).toBeGreaterThan(index('configure-aws-credentials'));
    const login = steps.find((s) => s.uses?.startsWith('aws-actions/configure-aws-credentials'));
    expect(login?.with?.['role-to-assume']).toBe('arn:aws:iam::386691060292:role/du-github-deploy');
    expect(login?.with?.['aws-region']).toBe('eu-central-1');
  });
});
