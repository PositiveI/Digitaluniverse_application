// E06-REQ-21 to E06-REQ-23: switching POST /statistic between windsports-data and windsports-ingest
// against a fake API Gateway client.
import { describe, expect, it } from 'vitest';
import { run, targetUri } from '../scripts/switch-api.ts';

const ARN = 'arn:aws:apigateway:eu-central-1:lambda:path/2015-03-31/functions/arn:aws:lambda:eu-central-1:111122223333:function:';
const uriOf = (fn: string) => `${ARN}${fn}/invocations`;

interface State {
  resources: Array<{ id: string; path: string }>;
  authorizationType: string;
  authorizerId?: string;
  type: string;
  uri: string;
  deploymentId: string;
}

interface Hooks {
  afterUpdate?: (s: State) => void;
  /** The /uri patch is accepted but not applied. */
  ignoreUriPatch?: boolean;
  /** CreateDeployment returns a new id but the stage keeps its deploymentId. */
  keepStageDeployment?: boolean;
  /** CreateDeployment fails this many times first. */
  failDeployments?: number;
}

function fakeApi(initial: Partial<State> = {}, hooks: Hooks = {}) {
  const state: State = {
    resources: [
      { id: 'fxroot', path: '/' },
      { id: 'fxres1', path: '/statistic' },
    ],
    authorizationType: 'CUSTOM',
    authorizerId: 'fxauth',
    type: 'AWS_PROXY',
    uri: uriOf('windsports-data'),
    deploymentId: 'fxdep0',
    ...initial,
  };
  const calls: Array<{ name: string; input: Record<string, unknown> }> = [];
  let deployments = 0;
  return {
    state,
    calls,
    async send(raw: unknown): Promise<unknown> {
      const command = raw as { constructor: { name: string }; input: Record<string, unknown> };
      const name = command.constructor.name;
      const input = command.input;
      calls.push({ name, input });
      expect(input.restApiId).toBe('togqfji5fj');
      switch (name) {
        case 'GetResourcesCommand':
          return { items: state.resources };
        case 'GetMethodCommand':
          expect(input).toMatchObject({ resourceId: 'fxres1', httpMethod: 'POST' });
          return { authorizationType: state.authorizationType, authorizerId: state.authorizerId, methodIntegration: { type: state.type, uri: state.uri } };
        case 'GetStageCommand':
          expect(input.stageName).toBe('windsports');
          return { deploymentId: state.deploymentId };
        case 'UpdateIntegrationCommand': {
          const ops = input.patchOperations as Array<{ op: string; path: string; value: string }>;
          expect(ops).toHaveLength(1);
          expect(ops[0].path).toBe('/uri');
          if (!hooks.ignoreUriPatch) state.uri = ops[0].value;
          hooks.afterUpdate?.(state);
          return {};
        }
        case 'CreateDeploymentCommand':
          if ((hooks.failDeployments ?? 0) > 0) {
            hooks.failDeployments! -= 1;
            throw Object.assign(new Error('fx secret'), { name: 'TooManyRequestsException' });
          }
          deployments += 1;
          if (!hooks.keepStageDeployment) state.deploymentId = `fxdep${deployments}`;
          return { id: `fxdep${deployments}` };
        default:
          throw new Error(`unexpected ${name}`);
      }
    },
  };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

const writes = (calls: Array<{ name: string }>) => calls.filter((c) => c.name === 'UpdateIntegrationCommand' || c.name === 'CreateDeploymentCommand');

describe('targetUri', () => {
  it('swaps only the function name', () => {
    expect(targetUri(uriOf('windsports-data'), 'ingest')).toBe(uriOf('windsports-ingest'));
    expect(targetUri(uriOf('windsports-ingest'), 'data')).toBe(uriOf('windsports-data'));
  });

  it.each([uriOf('other-fn'), uriOf('windsports-data:live'), `${uriOf('windsports-data')}x`, 'https://example.org'])('refuses %s', (uri) => {
    expect(() => targetUri(uri, 'ingest')).toThrow('Integration zeigt nicht');
  });
});

describe('dry run (default)', () => {
  it('--to ingest lists UpdateIntegration (only /uri) and CreateDeployment of the stage, changes nothing', async () => {
    const api = fakeApi();
    const { out, io: output } = io();
    expect(await run(['--to', 'ingest'], output, () => api)).toBe(0);
    expect(writes(api.calls)).toEqual([]);
    expect(out.join('\n')).toContain(`UpdateIntegration restApiId=togqfji5fj resourceId=fxres1 httpMethod=POST patch replace /uri = ${uriOf('windsports-ingest')}`);
    expect(out.join('\n')).toContain('CreateDeployment restApiId=togqfji5fj stageName=windsports');
    expect(out.at(-1)).toBe('Trockenlauf: nichts geändert. Mit --apply ausführen.');
  });

  it('--to data when already on data: says so and that --apply only rolls out the stage', async () => {
    const api = fakeApi();
    const { out, io: output } = io();
    expect(await run(['--to', 'data'], output, () => api)).toBe(0);
    expect(writes(api.calls)).toEqual([]);
    expect(out.join('\n')).toContain('Integration zeigt schon auf windsports-data; mit --apply wird nur die Stage neu ausgerollt.');
    expect(out.join('\n')).not.toContain('UpdateIntegration');
    expect(out.at(-1)).toBe('Trockenlauf: nichts geändert. Mit --apply ausführen.');
  });
});

describe('--apply', () => {
  it('--to ingest: integration on windsports-ingest, new deployment, authorizer, path and AWS_PROXY unchanged', async () => {
    const api = fakeApi();
    const { out, err, io: output } = io();
    expect(await run(['--to', 'ingest', '--apply', '--profile', 'fx-sso'], output, () => api)).toBe(0);
    expect(err).toEqual([]);
    expect(api.state.uri).toBe(uriOf('windsports-ingest'));
    expect(api.state).toMatchObject({ authorizationType: 'CUSTOM', authorizerId: 'fxauth', type: 'AWS_PROXY', deploymentId: 'fxdep1' });
    expect(writes(api.calls).map((c) => c.name)).toEqual(['UpdateIntegrationCommand', 'CreateDeploymentCommand']);
    const deploy = api.calls.find((c) => c.name === 'CreateDeploymentCommand')!;
    expect(deploy.input.stageName).toBe('windsports');
    expect(out.at(-1)).toContain('Umgeschaltet auf windsports-ingest');
    expect(out.at(-1)).toContain('fxdep1');
  });

  it('--to data (way back) from ingest', async () => {
    const api = fakeApi({ uri: uriOf('windsports-ingest') });
    expect(await run(['--to', 'data', '--apply'], io().io, () => api)).toBe(0);
    expect(api.state.uri).toBe(uriOf('windsports-data'));
    expect(api.state.deploymentId).toBe('fxdep1');
  });

  it('rerun after a failed CreateDeployment: first run warns (half switched), rerun only deploys and checks', async () => {
    const api = fakeApi({}, { failDeployments: 1 });
    const first = io();
    expect(await run(['--to', 'ingest', '--apply'], first.io, () => api)).toBe(1);
    expect(first.err[0]).toBe('Fehler: TooManyRequestsException');
    expect(first.err[1]).toContain('Integration zeigt schon auf windsports-ingest, ist aber vielleicht nicht ausgerollt');
    expect(first.err[1]).toContain('--to ingest --apply');
    expect(api.state).toMatchObject({ uri: uriOf('windsports-ingest'), deploymentId: 'fxdep0' });

    const callsBefore = api.calls.length;
    const second = io();
    expect(await run(['--to', 'ingest', '--apply'], second.io, () => api)).toBe(0);
    expect(writes(api.calls.slice(callsBefore)).map((c) => c.name)).toEqual(['CreateDeploymentCommand']);
    expect(api.state.deploymentId).toBe('fxdep1');
    expect(second.out.at(-1)).toContain('Umgeschaltet auf windsports-ingest');
  });

  it('an error before UpdateIntegration gives no half-switched warning', async () => {
    const api = fakeApi({}, { failDeployments: 0 });
    const failing = { send: async (c: unknown) => ((c as { constructor: { name: string } }).constructor.name === 'GetStageCommand' ? Promise.reject(Object.assign(new Error('x'), { name: 'NotFoundException' })) : api.send(c)) };
    const { err, io: output } = io();
    expect(await run(['--to', 'ingest', '--apply'], output, () => failing)).toBe(1);
    expect(err).toEqual(['Fehler: NotFoundException']);
    expect(writes(api.calls)).toEqual([]);
  });

  it.each([
    ['the /uri patch is ignored', { ignoreUriPatch: true }, 'Integration-URI'],
    ['the stage keeps its old deployment', { keepStageDeployment: true }, 'Deployment der Stage'],
    ['the integration type changes to AWS', { afterUpdate: (s: State) => void (s.type = 'AWS') }, 'Integrationstyp'],
  ])('self-check after --apply: %s → exit 1', async (_label, hooks, problem) => {
    const api = fakeApi({}, hooks as Hooks);
    const { out, err, io: output } = io();
    expect(await run(['--to', 'ingest', '--apply'], output, () => api)).toBe(1);
    expect(err[0]).toContain('Prüfung nach dem Umschalten fehlgeschlagen');
    expect(err[0]).toContain(problem);
    expect(out.join('\n')).not.toContain('Umgeschaltet');
  });

  it('a difference after the switch (authorizer gone) ends with exit 1', async () => {
    const api = fakeApi({}, { afterUpdate: (s) => void (s.authorizerId = undefined) });
    const { err, io: output } = io();
    expect(await run(['--to', 'ingest', '--apply'], output, () => api)).toBe(1);
    expect(err[0]).toContain('Prüfung nach dem Umschalten fehlgeschlagen: Authorizer');
  });
});

describe('stops before any change', () => {
  it.each([
    ['integration on another function', { uri: uriOf('other-fn') }, 'Integration zeigt nicht'],
    ['integration type AWS', { type: 'AWS' }, 'Integrationstyp ist AWS'],
    ['no Lambda authorizer', { authorizationType: 'NONE', authorizerId: undefined }, 'keinen Lambda-Authorizer'],
    ['path missing', { resources: [{ id: 'fxroot', path: '/' }] }, 'Ressource /statistic nicht eindeutig'],
  ])('%s: exit 1, no write', async (_label, initial, message) => {
    const api = fakeApi(initial as Partial<State>);
    const { err, io: output } = io();
    expect(await run(['--to', 'ingest', '--apply'], output, () => api)).toBe(1);
    expect(writes(api.calls)).toEqual([]);
    expect(err[0]).toContain(message);
  });

  it('AWS error: exit 1 with the error name only', async () => {
    const api = { send: async () => Promise.reject(Object.assign(new Error('secret arn'), { name: 'AccessDeniedException' })) };
    const { err, io: output } = io();
    expect(await run(['--to', 'ingest'], output, () => api)).toBe(1);
    expect(err).toEqual(['Fehler: AccessDeniedException']);
  });

  it('usage: --to is required and only ingest or data', async () => {
    for (const argv of [[], ['--to', 'other'], ['--apply']]) {
      const { err, io: output } = io();
      expect(await run(argv, output, () => fakeApi())).toBe(2);
      expect(err[0]).toContain('usage: npm run switch-api');
    }
  });
});
