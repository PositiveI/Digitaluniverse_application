// Switches POST /statistic of the REST API windsports-statistics between the Lambdas windsports-data
// (old, rewrites daten.csv) and windsports-ingest (Story 6.1) and rolls out the stage windsports again
// (E06-REQ-21 to E06-REQ-23). Run by the operator locally with the SSO profile:
//
//   npm run switch-api -w windsports -- --to ingest --profile <sso>            # dry run: shows the calls
//   npm run switch-api -w windsports -- --to ingest --profile <sso> --apply    # switch
//   npm run switch-api -w windsports -- --to data --profile <sso> --apply      # way back
//
// Changes only the integration URI of the method (PATCH /uri, the function name swapped in the current
// URI) and creates a deployment of the stage. Path, stage, authorizer basic_auth and integration type stay;
// after --apply the script reads them again and ends with exit code 1 on any difference. It stops before
// any change when the current integration is not an AWS_PROXY to windsports-data or windsports-ingest.
// Exit codes: 0 done, 1 AWS error or check failed, 2 usage error. A rerun after a failed CreateDeployment
// (integration already on the target) only rolls out the stage again.
import { parseArgs } from 'node:util';
import {
  APIGatewayClient,
  CreateDeploymentCommand,
  GetMethodCommand,
  GetResourcesCommand,
  GetStageCommand,
  UpdateIntegrationCommand,
} from '@aws-sdk/client-api-gateway';
import { WINDSPORTS_API, WINDSPORTS_DATA_FUNCTION, WINDSPORTS_INGEST_FUNCTION } from '../../shared/src/windsports-events.ts';
import { errorName } from '../src/ingest.ts';

export type Target = 'ingest' | 'data';
export const TARGET_FUNCTION: Record<Target, string> = { ingest: WINDSPORTS_INGEST_FUNCTION, data: WINDSPORTS_DATA_FUNCTION };

export type ApiCommand =
  | GetResourcesCommand
  | GetMethodCommand
  | GetStageCommand
  | UpdateIntegrationCommand
  | CreateDeploymentCommand;

/** The part of the API Gateway client the script uses; tests pass a fake. */
export interface ApiGatewayLike {
  send(command: ApiCommand): Promise<unknown>;
}

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export interface Options {
  readonly to: Target;
  readonly apply: boolean;
  readonly profile?: string;
}

export class UsageError extends Error {}
/** The API is not in the expected state; nothing (more) is changed. */
export class CheckError extends Error {}

const USAGE = 'usage: npm run switch-api -w windsports -- --to ingest|data [--profile <sso>] [--apply]';

export function parseOptions(argv: readonly string[]): Options {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        to: { type: 'string' },
        apply: { type: 'boolean', default: false },
        profile: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  if (values.to !== 'ingest' && values.to !== 'data') throw new UsageError(`--to must be ingest or data\n${USAGE}`);
  return { to: values.to, apply: values.apply ?? false, profile: values.profile };
}

/** Lambda proxy integration URI of a function of the app; captures the function's ARN prefix and name. */
const URI = new RegExp(
  `^(arn:aws:apigateway:${WINDSPORTS_API.region}:lambda:path/2015-03-31/functions/arn:aws:lambda:${WINDSPORTS_API.region}:\\d{12}:function:)` +
    `(${WINDSPORTS_DATA_FUNCTION}|${WINDSPORTS_INGEST_FUNCTION})(/invocations)$`,
);

/** URI with the function name swapped; throws CheckError when the URI is not one of the two functions. */
export function targetUri(currentUri: string, to: Target): string {
  const m = URI.exec(currentUri);
  if (!m) throw new CheckError(`Integration zeigt nicht auf ${WINDSPORTS_DATA_FUNCTION} oder ${WINDSPORTS_INGEST_FUNCTION}`);
  return `${m[1]}${TARGET_FUNCTION[to]}${m[3]}`;
}

interface MethodState {
  readonly authorizationType?: string;
  readonly authorizerId?: string;
  readonly integrationType?: string;
  readonly uri?: string;
}

const { restApiId, stage: stageName, resourcePath, httpMethod } = WINDSPORTS_API;

async function findResourceId(api: ApiGatewayLike): Promise<string> {
  let position: string | undefined;
  const matches: string[] = [];
  do {
    const page = (await api.send(new GetResourcesCommand({ restApiId, limit: 500, position }))) as {
      items?: Array<{ id?: string; path?: string }>;
      position?: string;
    };
    for (const item of page.items ?? []) if (item.path === resourcePath && item.id) matches.push(item.id);
    position = page.position;
  } while (position);
  if (matches.length !== 1) throw new CheckError(`Ressource ${resourcePath} nicht eindeutig gefunden (${matches.length})`);
  return matches[0];
}

async function readMethod(api: ApiGatewayLike, resourceId: string): Promise<MethodState> {
  const method = (await api.send(new GetMethodCommand({ restApiId, resourceId, httpMethod }))) as {
    authorizationType?: string;
    authorizerId?: string;
    methodIntegration?: { type?: string; uri?: string };
  };
  return {
    authorizationType: method.authorizationType,
    authorizerId: method.authorizerId,
    integrationType: method.methodIntegration?.type,
    uri: method.methodIntegration?.uri,
  };
}

async function readDeploymentId(api: ApiGatewayLike): Promise<string | undefined> {
  const stage = (await api.send(new GetStageCommand({ restApiId, stageName }))) as { deploymentId?: string };
  return stage.deploymentId;
}

/** Runs the switch; returns the exit code. Output goes only through `io`. */
export async function run(argv: readonly string[], io: Output, makeApi: (profile?: string) => ApiGatewayLike): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    io.err(err instanceof UsageError ? err.message : USAGE);
    return 2;
  }
  // Set once UpdateIntegration went through: an error after it leaves the API half switched.
  let integrationChanged = false;
  const to: Target = options.to;
  try {
    const api = makeApi(options.profile);
    const resourceId = await findResourceId(api);
    const before = await readMethod(api, resourceId);
    if (before.integrationType !== 'AWS_PROXY') throw new CheckError(`Integrationstyp ist ${before.integrationType ?? '(keiner)'}, erwartet AWS_PROXY`);
    if (before.authorizationType !== 'CUSTOM' || !before.authorizerId) throw new CheckError('Methode hat keinen Lambda-Authorizer (CUSTOM)');
    const uri = targetUri(before.uri ?? '', options.to);
    const target = TARGET_FUNCTION[options.to];
    // Already set, e.g. a previous --apply changed the integration but CreateDeployment failed:
    // only the deployment of the stage is left to do.
    const alreadySet = uri === before.uri;

    io.out(`API ${restApiId}, ${httpMethod} ${resourcePath} (Ressource ${resourceId}), Authorizer ${before.authorizerId}, Stage ${stageName}`);
    io.out('Geplante Aufrufe:');
    if (alreadySet) {
      io.out(`  Integration zeigt schon auf ${target}; mit --apply wird nur die Stage neu ausgerollt.`);
      io.out(`  1. CreateDeployment restApiId=${restApiId} stageName=${stageName}`);
    } else {
      io.out(`  1. UpdateIntegration restApiId=${restApiId} resourceId=${resourceId} httpMethod=${httpMethod} patch replace /uri = ${uri}`);
      io.out(`  2. CreateDeployment restApiId=${restApiId} stageName=${stageName}`);
    }
    if (!options.apply) {
      io.out('Trockenlauf: nichts geändert. Mit --apply ausführen.');
      return 0;
    }

    const previousDeployment = await readDeploymentId(api);
    if (!alreadySet) {
      await api.send(
        new UpdateIntegrationCommand({
          restApiId,
          resourceId,
          httpMethod,
          patchOperations: [{ op: 'replace', path: '/uri', value: uri }],
        }),
      );
      integrationChanged = true;
    }
    const deployment = (await api.send(
      new CreateDeploymentCommand({ restApiId, stageName, description: `${httpMethod} ${resourcePath} -> ${target} (switch-api)` }),
    )) as { id?: string };

    // E06-REQ-23: read everything again and compare.
    const problems: string[] = [];
    const after = await readMethod(api, resourceId);
    if ((await findResourceId(api)) !== resourceId) problems.push('Pfad');
    if (after.authorizationType !== before.authorizationType || after.authorizerId !== before.authorizerId) problems.push('Authorizer');
    if (after.integrationType !== 'AWS_PROXY') problems.push('Integrationstyp');
    if (after.uri !== uri) problems.push('Integration-URI');
    const deploymentId = await readDeploymentId(api);
    if (!deployment.id || deploymentId !== deployment.id || deploymentId === previousDeployment) problems.push('Deployment der Stage');
    if (problems.length > 0) {
      io.err(`Prüfung nach dem Umschalten fehlgeschlagen: ${problems.join(', ')}. Rückweg siehe docs/windsports-umstellung.md.`);
      return 1;
    }
    io.out(`Umgeschaltet auf ${target}: Pfad, Authorizer und AWS_PROXY gleich, neue Deployment-ID ${deploymentId} (vorher ${previousDeployment ?? '-'}).`);
    return 0;
  } catch (err) {
    if (err instanceof CheckError) {
      io.err(`Abbruch: ${err.message}`);
      return 1;
    }
    io.err(`Fehler: ${errorName(err)}`);
    if (integrationChanged) {
      io.err(
        `Achtung: die Integration zeigt schon auf ${TARGET_FUNCTION[to]}, ist aber vielleicht nicht ausgerollt. ` +
          `Befehl mit --to ${to} --apply wiederholen oder Rückweg nach docs/windsports-umstellung.md.`,
      );
    }
    return 1;
  }
}

if (import.meta.main) {
  const code = await run(
    process.argv.slice(2),
    { out: (line) => console.log(line), err: (line) => console.error(line) },
    (profile) => new APIGatewayClient({ region: WINDSPORTS_API.region, ...(profile ? { profile } : {}) }),
  );
  process.exitCode = code;
}
