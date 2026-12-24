// @ts-check
import { defineConfig } from 'astro/config';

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
});
