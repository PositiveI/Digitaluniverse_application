import { App } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDuApp } from '../lib/du-app.ts';

const siteDir = fileURLToPath(new URL('../../site/dist', import.meta.url));
if (!existsSync(siteDir)) {
  throw new Error(`Site build missing at ${siteDir}: run "npm run build" first.`);
}

const app = new App();
// Story 2.3 «Release-Sperre»: deploy-prod.yml sets DU_STAGE=prod on the job, so a prod deploy refuses while
// a release blocker is left (check:release rules). Test deploys and local synth (DU_STAGE unset) are unguarded.
const prodRelease = (process.env.DU_STAGE ?? '').trim().toLowerCase() === 'prod';
buildDuApp(app, { siteDir, prodRelease });
app.synth();
