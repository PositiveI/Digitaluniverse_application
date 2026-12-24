import { App } from 'aws-cdk-lib';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildDuApp } from '../lib/du-app.ts';

const siteDir = fileURLToPath(new URL('../../site/dist', import.meta.url));
if (!existsSync(siteDir)) {
  throw new Error(`Site build missing at ${siteDir}: run "npm run build" first.`);
}

const app = new App();
buildDuApp(app, { siteDir });
app.synth();
