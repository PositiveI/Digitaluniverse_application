// @ts-check
import { readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { EA_ASSET_PREFIXES, eaEnabled } from './src/features.ts';

/**
 * Switch DU_EA (src/features.ts): with DU_EA=off no EA page is built, but Astro still emits the assets
 * of the route (stylesheet, portrait stand-in with PLATZHALTER). Remove them after the build so nothing
 * of the microsite is delivered and the release check does not name it. No-op while DU_EA is on.
 * @returns {import('astro').AstroIntegration}
 */
function eaSwitch() {
  return {
    name: 'du-ea-switch',
    hooks: {
      'astro:build:done': ({ dir, logger }) => {
        if (eaEnabled()) return;
        const assets = new URL('_astro/', dir);
        for (const name of readdirSync(assets)) {
          if (!EA_ASSET_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
          rmSync(fileURLToPath(new URL(name, assets)));
          logger.info(`DU_EA=off: removed _astro/${name}`);
        }
      },
    },
  };
}

// Static output only (AD-2). Paths follow AD-3: every page lives under /de/ or /en/.
// Language detection for "/" is done by the CloudFront Function, not by Astro.
export default defineConfig({
  output: 'static',
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
  i18n: {
    locales: ['de', 'en'],
    defaultLocale: 'en',
    routing: {
      prefixDefaultLocale: true,
      redirectToDefaultLocale: false,
    },
  },
  integrations: [eaSwitch()],
});
