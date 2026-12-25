import { App } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDuApp } from '../lib/du-app.ts';

const siteDir = fileURLToPath(new URL('../../site/dist', import.meta.url));
if (!existsSync(siteDir)) {
  throw new Error(`Site build missing at ${siteDir}: run "npm run build" first.`);
}

const app = new App();
// E04 Decision prod: deploy-prod.yml sets DU_STAGE=prod on the job, so a prod deploy refuses a site
// build with shop pages. Test deploys and local synth (DU_STAGE unset) synthesise the whole app unguarded.
const prodRelease = (process.env.DU_STAGE ?? '').trim().toLowerCase() === 'prod';
buildDuApp(app, { siteDir, prodRelease });
app.synth();
