// Matrix of the CloudFront Function (AD-3, INV-1, E01-REQ-01..03). The function file is
// loaded as plain script with node:vm, the way CloudFront runs it (no module system).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { slugPairs } from '../../site/src/i18n.ts';
import { LANG_REDIRECT_FUNCTION_FILE } from '../lib/web-stage.ts';

type Value = { value: string; multiValue?: Array<{ value: string }> };
interface CfRequest {
  method: string;
  uri: string;
  querystring: Record<string, Value>;
  headers: Record<string, Value>;
  cookies: Record<string, Value>;
}
interface CfResponse {
  statusCode: number;
  statusDescription: string;
  headers: Record<string, Value>;
}

const source = readFileSync(LANG_REDIRECT_FUNCTION_FILE, 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context, { filename: 'lang-redirect.js' });
const handler = context.handler as (event: { request: CfRequest }) => CfRequest | CfResponse;
const SLUGS = context.SLUGS as Record<'de' | 'en', Record<string, string>>;

function run(uri: string, opts: { acceptLanguage?: string; lang?: string; query?: Record<string, string> } = {}) {
  const request: CfRequest = {
    method: 'GET',
    uri,
    querystring: Object.fromEntries(Object.entries(opts.query ?? {}).map(([k, v]) => [k, { value: v }])),
    headers: opts.acceptLanguage === undefined ? {} : { 'accept-language': { value: opts.acceptLanguage } },
    cookies: opts.lang === undefined ? {} : { lang: { value: opts.lang } },
  };
  return handler({ request });
}

function expectRedirect(result: CfRequest | CfResponse, status: number, location: string) {
  expect(result).toHaveProperty('statusCode', status);
  expect((result as CfResponse).headers.location.value).toBe(location);
}

function expectPassThrough(result: CfRequest | CfResponse, uri: string) {
  expect(result).not.toHaveProperty('statusCode');
  expect((result as CfRequest).uri).toBe(uri);
}

describe('lang-redirect CloudFront Function', () => {
  it('E01-REQ-01: German browser on / -> 302 /de/', () => {
    expectRedirect(run('/', { acceptLanguage: 'de-CH,de;q=0.9' }), 302, '/de/');
  });

  it('E01-REQ-02: other browser on / -> 302 /en/', () => {
    expectRedirect(run('/', { acceptLanguage: 'fr-CH' }), 302, '/en/');
  });

  it('E01-REQ-02: missing Accept-Language -> /en/', () => {
    expectRedirect(run('/'), 302, '/en/');
  });

  it.each([
    ['fr-CH, de;q=0.9', '/en/'],
    ['en-US,en;q=0.9,de;q=0.8', '/en/'],
    ['fr;q=0.5, de-AT;q=0.8', '/de/'],
    ['de', '/de/'],
    ['DE-ch', '/de/'],
    ['dex', '/en/'],
    ['de;q=0', '/en/'],
    ['*', '/en/'],
    ['', '/en/'],
    ['de;q=abc, en;q=0.1', '/en/'],
    ['fr;q=0.8, de-CH;Q = 0.5', '/en/'],
    ['fr;q=0.4, de-CH;Q = 0.5', '/de/'],
  ])('Accept-Language "%s" -> %s (highest q wins)', (acceptLanguage, location) => {
    expectRedirect(run('/', { acceptLanguage }), 302, location);
  });

  it('E01-REQ-03: cookie lang=en beats a German browser', () => {
    expectRedirect(run('/', { acceptLanguage: 'de-CH', lang: 'en' }), 302, '/en/');
  });

  it('E01-REQ-03: cookie lang=de beats an English browser', () => {
    expectRedirect(run('/', { acceptLanguage: 'en-US', lang: 'de' }), 302, '/de/');
  });

  it('E01-REQ-03: cookie with another value is ignored', () => {
    expectRedirect(run('/', { acceptLanguage: 'de-CH', lang: 'fr' }), 302, '/de/');
    expectRedirect(run('/', { acceptLanguage: 'fr-CH', lang: 'DE' }), 302, '/en/');
  });

  it('E01-REQ-01: path without prefix keeps the page', () => {
    expectRedirect(run('/impressum/', { acceptLanguage: 'de-CH' }), 302, '/de/impressum/');
    expectRedirect(run('/impressum', { acceptLanguage: 'de-CH' }), 302, '/de/impressum/');
  });

  it('path without prefix translates known slugs into the target language', () => {
    expectRedirect(run('/impressum/', { acceptLanguage: 'fr' }), 302, '/en/imprint/');
    expectRedirect(run('/privacy/', { acceptLanguage: 'de' }), 302, '/de/datenschutz/');
    expectRedirect(run('/some/page/'), 302, '/en/some/page/');
  });

  it('Story 2.2: translates every path segment (checkout, confirmation, terms)', () => {
    expectRedirect(run('/shop/kasse/', { acceptLanguage: 'en' }), 302, '/en/shop/checkout/');
    expectRedirect(run('/shop/checkout/', { acceptLanguage: 'de' }), 302, '/de/shop/kasse/');
    expectRedirect(run('/shop/confirmation/', { acceptLanguage: 'de' }), 302, '/de/shop/bestaetigung/');
    expectRedirect(run('/agb/', { acceptLanguage: 'en' }), 302, '/en/terms/');
    expectRedirect(run('/terms/', { lang: 'de' }), 302, '/de/agb/');
    expectRedirect(run('/shop/sup-board-lock/', { acceptLanguage: 'de' }), 302, '/de/shop/sup-board-lock/');
  });

  it('Story 2.2: the QR file goes to S3 unchanged', () => {
    expectPassThrough(run('/shop/twint-qr.png'), '/shop/twint-qr.png');
  });

  describe('Story 2.3, AD-21: the admin has no language redirect', () => {
    it('/admin -> 301 /admin/, keeping the query string', () => {
      expectRedirect(run('/admin', { acceptLanguage: 'de' }), 301, '/admin/');
      expectRedirect(run('/admin', { query: { code: 'x', state: 'y' } }), 301, '/admin/?code=x&state=y');
    });

    it.each(['/admin/', '/admin/orders/DU-2027-0001', '/admin/orders/DU-2027-0001/', '/admin/kennzahlen', '/admin/windsports/', '/admin/windsports'])(
      '%s is served as /admin/index.html without redirect, whatever the language',
      (uri) => {
        expectPassThrough(run(uri, { acceptLanguage: 'en-US', lang: 'en' }), '/admin/index.html');
        expectPassThrough(run(uri, { acceptLanguage: 'de-CH' }), '/admin/index.html');
      },
    );

    it('the Cognito callback /admin/?code=…&state=… keeps its query string', () => {
      const result = run('/admin/', { query: { code: 'abc', state: 'xyz' } }) as CfRequest;
      expect(result.uri).toBe('/admin/index.html');
      expect(result.querystring).toEqual({ code: { value: 'abc' }, state: { value: 'xyz' } });
    });

    it('/admin/index.html and /admin/config.json go to S3 unchanged', () => {
      expectPassThrough(run('/admin/index.html'), '/admin/index.html');
      expectPassThrough(run('/admin/config.json'), '/admin/config.json');
    });

    it('Story 6.3: the world map /admin/windsports-world.svg goes to S3 unchanged', () => {
      expectPassThrough(run('/admin/windsports-world.svg', { acceptLanguage: 'en-US', lang: 'en' }), '/admin/windsports-world.svg');
    });

    it('a path that only starts with admin is not the admin', () => {
      expectRedirect(run('/administration/', { acceptLanguage: 'de' }), 302, '/de/administration/');
    });
  });

  it('E02-REQ-02: store link /windsports/ with a German browser -> 302 /de/windsports/', () => {
    expectRedirect(run('/windsports/', { acceptLanguage: 'de-CH,de;q=0.9' }), 302, '/de/windsports/');
    expectRedirect(run('/windsports', { acceptLanguage: 'de-CH' }), 302, '/de/windsports/');
  });

  it('E02-REQ-02: store link /windsports/ with another browser -> 302 /en/windsports/', () => {
    expectRedirect(run('/windsports/', { acceptLanguage: 'en-US,en;q=0.9' }), 302, '/en/windsports/');
    expectRedirect(run('/windsports/'), 302, '/en/windsports/');
  });

  it('E02-REQ-02: cookie lang beats the browser on /windsports/', () => {
    expectRedirect(run('/windsports/', { acceptLanguage: 'en-US', lang: 'de' }), 302, '/de/windsports/');
    expectRedirect(run('/windsports/', { acceptLanguage: 'de-CH', lang: 'en' }), 302, '/en/windsports/');
  });

  it('E02-REQ-01: /de/windsports/ and /en/windsports/ are served without redirect', () => {
    expectPassThrough(run('/de/windsports/', { acceptLanguage: 'en-US' }), '/de/windsports/index.html');
    expectPassThrough(run('/en/windsports/', { lang: 'de' }), '/en/windsports/index.html');
  });

  describe('E03-REQ-02: consulting microsite without prefix', () => {
    it.each(['/enterprise-architecture/', '/enterprise-architektur/', '/enterprise-architecture', '/enterprise-architektur'])(
      '%s with a German browser -> /de/enterprise-architektur/',
      (uri) => {
        expectRedirect(run(uri, { acceptLanguage: 'de-CH' }), 302, '/de/enterprise-architektur/');
      },
    );

    it.each(['/enterprise-architecture/', '/enterprise-architektur/'])(
      '%s with another or no browser language -> /en/enterprise-architecture/',
      (uri) => {
        expectRedirect(run(uri, { acceptLanguage: 'en-US' }), 302, '/en/enterprise-architecture/');
        expectRedirect(run(uri), 302, '/en/enterprise-architecture/');
      },
    );

    it.each(['/enterprise-architecture/', '/enterprise-architektur/'])('%s: cookie lang beats the browser', (uri) => {
      expectRedirect(run(uri, { acceptLanguage: 'de-CH', lang: 'en' }), 302, '/en/enterprise-architecture/');
      expectRedirect(run(uri, { acceptLanguage: 'en-US', lang: 'de' }), 302, '/de/enterprise-architektur/');
    });

    it('prefixed microsite is served from index.html', () => {
      expectPassThrough(run('/de/enterprise-architektur/'), '/de/enterprise-architektur/index.html');
      expectPassThrough(run('/en/enterprise-architecture/'), '/en/enterprise-architecture/index.html');
    });
  });

  it('redirect keeps the query string', () => {
    expectRedirect(run('/', { acceptLanguage: 'de', query: { a: '1', b: '' } }), 302, '/de/?a=1&b');
  });

  it('redirects are not cached by browsers', () => {
    const result = run('/', { acceptLanguage: 'de' }) as CfResponse;
    expect(result.headers['cache-control'].value).toBe('no-store');
  });

  it('INV-1: prefixed page is served from index.html without redirect', () => {
    expectPassThrough(run('/de/', { acceptLanguage: 'fr', lang: 'en' }), '/de/index.html');
    expectPassThrough(run('/en/'), '/en/index.html');
    expectPassThrough(run('/de/impressum/'), '/de/impressum/index.html');
    expectPassThrough(run('/de/gibtsnicht/'), '/de/gibtsnicht/index.html');
  });

  it('INV-1: prefix without trailing slash -> 301 with slash', () => {
    expectRedirect(run('/de'), 301, '/de/');
    expectRedirect(run('/en'), 301, '/en/');
    expectRedirect(run('/de/impressum'), 301, '/de/impressum/');
    expectRedirect(run('/de', { query: { x: 'y' } }), 301, '/de/?x=y');
  });

  it('files go to S3 unchanged', () => {
    expectPassThrough(run('/_astro/x.css', { acceptLanguage: 'de' }), '/_astro/x.css');
    expectPassThrough(run('/favicon.svg', { acceptLanguage: 'de' }), '/favicon.svg');
    expectPassThrough(run('/404.html'), '/404.html');
    expectPassThrough(run('/de/image.png'), '/de/image.png');
  });

  it('does not treat other prefixes starting with de/en as language', () => {
    expectRedirect(run('/dev/', { acceptLanguage: 'de' }), 302, '/de/dev/');
    expectRedirect(run('/english/', { acceptLanguage: 'fr' }), 302, '/en/english/');
  });

  it('slug map matches site/src/i18n.ts', () => {
    const expected = {
      de: Object.fromEntries(slugPairs.map((p) => [p.en, p.de])),
      en: Object.fromEntries(slugPairs.map((p) => [p.de, p.en])),
    };
    expect(JSON.parse(JSON.stringify(SLUGS))).toEqual(expected);
  });

  it('stays within the CloudFront Function size limit (10 KB)', () => {
    expect(Buffer.byteLength(source)).toBeLessThan(10 * 1024);
  });
});
