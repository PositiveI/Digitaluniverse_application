// UI texts and slug pairs for both languages (AD-3, INV-8).
// Texts of the shared layout and the home page; the legal texts live in their pages,
// the areas in areas.ts and the operator data in imprint.ts.

export const languages = ['de', 'en'] as const;
export type Lang = (typeof languages)[number];

export const ui = {
  de: {
    siteName: 'Digital Universe',
    homeLabel: 'Digital Universe, zur Startseite',
    switchLabel: 'Sprache',
    switchTo: 'English',
    imprint: 'Impressum',
    privacy: 'Datenschutz',
    footerLabel: 'Rechtliches',
    notFoundTitle: 'Seite nicht gefunden',
    notFoundLabel: 'Fehler 404',
    notFoundText: 'Diese Seite gibt es nicht.',
    backHome: 'Zurück zur Startseite',
    homeTitle: 'Das Labor',
    homeDescription:
      'Digital Universe ist ein Labor für eigene Ideen: Garmin-Apps, 3D-Druckteile und Enterprise Architektur.',
    homePill: 'Das Labor von Digital Universe',
    homeHeadingBefore: 'Aus Ideen werden ',
    homeHeadingHighlight: 'Produkte, die laufen',
    homeHeadingAfter: '.',
    homeIntro: 'Garmin-Apps, 3D-Druckteile und Enterprise Architektur – digital gedacht, Ende zu Ende gebaut.',
    // DU_EA=off (features.ts): description and intro of the home page without Enterprise Architektur.
    homeDescriptionNoEa: 'Digital Universe ist ein Labor für eigene Ideen: Garmin-Apps und 3D-Druckteile.',
    homeIntroNoEa: 'Garmin-Apps und 3D-Druckteile – digital gedacht, Ende zu Ende gebaut.',
    areasLabel: 'Bereiche',
    areaLivePage: 'Zur Seite →',
    areaLiveShop: 'Zum Shop →',
    areaSoonPage: 'Seite folgt',
    areaSoonShop: 'Shop folgt',
  },
  en: {
    siteName: 'Digital Universe',
    homeLabel: 'Digital Universe, home page',
    switchLabel: 'Language',
    switchTo: 'Deutsch',
    imprint: 'Imprint',
    privacy: 'Privacy',
    footerLabel: 'Legal',
    notFoundTitle: 'Page not found',
    notFoundLabel: 'Error 404',
    notFoundText: 'This page does not exist.',
    backHome: 'Back to the home page',
    homeTitle: 'The lab',
    homeDescription:
      'Digital Universe is a lab for its own ideas: Garmin apps, 3D-printed parts and enterprise architecture.',
    homePill: 'The Digital Universe lab',
    homeHeadingBefore: 'Turning ideas into ',
    homeHeadingHighlight: 'products that work',
    homeHeadingAfter: '.',
    homeIntro: 'Garmin apps, 3D-printed parts and enterprise architecture – digital first, built end to end.',
    homeDescriptionNoEa: 'Digital Universe is a lab for its own ideas: Garmin apps and 3D-printed parts.',
    homeIntroNoEa: 'Garmin apps and 3D-printed parts – digital first, built end to end.',
    areasLabel: 'Areas',
    areaLivePage: 'Visit page →',
    areaLiveShop: 'Visit shop →',
    areaSoonPage: 'Page coming soon',
    areaSoonShop: 'Shop coming soon',
  },
} as const satisfies Record<Lang, Record<string, string>>;

/** Slugs of the consulting microsite Enterprise Architektur (E03-REQ-01). */
export const consultingSlugs: Readonly<Record<Lang, string>> = {
  de: 'enterprise-architektur',
  en: 'enterprise-architecture',
};

/** Shop pages of Story 2.2 (D-10, INV-8): checkout /de/shop/kasse/, confirmation, terms /de/agb/. */
export const checkoutSlugs: Readonly<Record<Lang, string>> = { de: 'kasse', en: 'checkout' };
export const confirmationSlugs: Readonly<Record<Lang, string>> = { de: 'bestaetigung', en: 'confirmation' };
export const termsSlugs: Readonly<Record<Lang, string>> = { de: 'agb', en: 'terms' };
/** Detail route of a product without a static page (Story 2.5, AD-35): /de/shop/artikel/?id=<slug>. */
export const detailSlugs: Readonly<Record<Lang, string>> = { de: 'artikel', en: 'item' };
/** Artikelgruppen: live route of a group without a static page: /de/shop/gruppe/?id=<slug>, /en/shop/group/?id=. */
export const groupLiveSlugs: Readonly<Record<Lang, string>> = { de: 'gruppe', en: 'group' };

/** Pages whose slug differs between the languages. Same slug in both languages otherwise. */
export const slugPairs: ReadonlyArray<Record<Lang, string>> = [
  { de: 'impressum', en: 'imprint' },
  { de: 'datenschutz', en: 'privacy' },
  consultingSlugs,
  checkoutSlugs,
  confirmationSlugs,
  termsSlugs,
  detailSlugs,
  groupLiveSlugs,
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
 * Same page in the other language: '/de/impressum/' -> '/en/imprint/', '/de/shop/kasse/' ->
 * '/en/shop/checkout/', '/en/' -> '/de/'. Every segment is translated; unknown slugs keep their name.
 * A path without a language prefix counts as English.
 */
export function alternatePath(path: string): string {
  const segments = path.split('/').filter((s) => s !== '');
  const from = isLang(segments[0]) ? segments.shift()! : undefined;
  const to: Lang = from === 'de' ? 'en' : 'de';
  const source: Lang = from === 'de' ? 'de' : 'en';
  segments.forEach((segment, i) => {
    const pair = slugPairs.find((p) => p[source] === segment);
    if (pair) segments[i] = pair[to];
  });
  return `/${[to, ...segments].join('/')}/`.replace(/\/{2,}/g, '/');
}
