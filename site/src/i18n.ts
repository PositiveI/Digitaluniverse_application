// UI texts and slug pairs for both languages (AD-3, INV-8).
// Page content lives in the pages; this file only holds what the shared layout needs.

export const languages = ['de', 'en'] as const;
export type Lang = (typeof languages)[number];

export const ui = {
  de: {
    siteName: 'Digital Universe',
    switchLabel: 'Sprache',
    switchTo: 'English',
    imprint: 'Impressum',
    privacy: 'Datenschutz',
    footerLabel: 'Rechtliches',
    notFoundTitle: 'Seite nicht gefunden',
    notFoundText: 'Diese Seite gibt es nicht.',
    backHome: 'Zur Startseite',
  },
  en: {
    siteName: 'Digital Universe',
    switchLabel: 'Language',
    switchTo: 'Deutsch',
    imprint: 'Imprint',
    privacy: 'Privacy',
    footerLabel: 'Legal',
    notFoundTitle: 'Page not found',
    notFoundText: 'This page does not exist.',
    backHome: 'Go to the home page',
  },
} as const satisfies Record<Lang, Record<string, string>>;

/** Pages whose slug differs between the languages. Same slug in both languages otherwise. */
export const slugPairs: ReadonlyArray<Record<Lang, string>> = [
  { de: 'impressum', en: 'imprint' },
  { de: 'datenschutz', en: 'privacy' },
];

export function otherLang(lang: Lang): Lang {
  return lang === 'de' ? 'en' : 'de';
}

export function isLang(value: string | undefined): value is Lang {
  return value === 'de' || value === 'en';
}

/** Path of a page in the given language, e.g. pagePath('de', 'imprint') -> '/de/impressum/'. */
export function pagePath(lang: Lang, page: 'home' | 'imprint' | 'privacy'): string {
  if (page === 'home') return `/${lang}/`;
  const pair = page === 'imprint' ? slugPairs[0] : slugPairs[1];
  return `/${lang}/${pair[lang]}/`;
}

/** Language of a path from its prefix, or undefined when it has none. */
export function langFromPath(path: string): Lang | undefined {
  const first = path.split('/')[1];
  return isLang(first) ? first : undefined;
}

/**
 * Same page in the other language: '/de/impressum/' -> '/en/imprint/', '/en/' -> '/de/'.
 * Unknown slugs keep their name. A path without a language prefix counts as English.
 */
export function alternatePath(path: string): string {
  const segments = path.split('/').filter((s) => s !== '');
  const from = isLang(segments[0]) ? segments.shift()! : undefined;
  const to: Lang = from === 'de' ? 'en' : 'de';
  const source: Lang = from === 'de' ? 'de' : 'en';
  if (segments.length > 0) {
    const pair = slugPairs.find((p) => p[source] === segments[0]);
    if (pair) segments[0] = pair[to];
  }
  return `/${[to, ...segments].join('/')}/`.replace(/\/{2,}/g, '/');
}
