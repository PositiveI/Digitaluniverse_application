// Microsite Windsports (E02): path, Connect IQ Store link, page texts and the app features
// in both languages. One source for the page and the tests. The page texts live here and not
// in i18n.ts so that the shared file stays untouched and later stories extend the page in one
// place: usage figures (Story 3.2, texts stats*; logic in windsports-stats.ts), shop teasers
// (Story 3.3, texts shop*, TEASER_SLUGS; section in WindsportsShop.astro).
// Feature texts are drafted from the app code (GarminIqWindsurf) and checked by the operator.
import type { ImageMetadata } from 'astro';
import type { Lang } from './i18n';
// Screenshots on the real watch (BRAND.md «Bildwelt»), delivered by the operator.
import mainDe from './assets/windsports/main-de.png';
import mainEn from './assets/windsports/main-en.png';
import map from './assets/windsports/map.png';
import timeDe from './assets/windsports/time-de.png';
import timeEn from './assets/windsports/time-en.png';
import settingsDe from './assets/windsports/settings-de.png';
import settingsEn from './assets/windsports/settings-en.png';

/** Path of the microsite: same slug in both languages (AD-3). */
export function windsportsPath(lang: Lang): string {
  return `/${lang}/windsports/`;
}

/**
 * Windsports entry in the Connect IQ Store (E02-REQ-21). One URL for both languages: the store
 * picks its language itself. Delivered by the operator on 2026-12-25.
 */
export const storeUrl = 'https://apps.garmin.com/apps/53e2dad4-250c-4487-b459-e9ea9bb257dd';

/**
 * Products teased in the section «Teile fürs Brett» (E02-REQ-13, Decision 2026-12-25), in this order.
 * Name, short text, price, image and status come from content/products (E02-REQ-15, AD-5).
 */
export const TEASER_SLUGS = ['windsurf-nose-guard', 'sup-board-lock'] as const;

/** Value of the query parameter on every teaser link of the microsite (E02-REQ-17, AD-31, OKR-4). */
export const TEASER_SRC = 'windsports';

export const windsportsText = {
  de: {
    title: 'Windsports',
    description:
      'Windsports ist eine App für Garmin-Uhren: Tempo, Bestwerte über 100 und 500 Meter, Halsen und Sessions für Windsurfen, Foilen und Kiten.',
    pill: 'Garmin-App für Windsurfer und Foiler',
    headingBefore: 'Dein Tempo auf dem Wasser, ',
    headingHighlight: 'direkt auf der Uhr',
    headingAfter: '.',
    intro:
      'Windsports zeichnet deine Session auf der Garmin-Uhr auf: Tempo, Bestwerte, Halsen und Distanz. Danach findest du alles in Garmin Connect.',
    storeButton: 'Zum Connect IQ Store',
    // Usage-figures band under the stage (Story 3.2, EXPERIENCE.md «Kennzahl-Band»).
    statsHeading: 'Windsports in Zahlen',
    statsWatches: 'Uhren nutzen Windsports',
    statsSessions: 'Sessions aufgezeichnet',
    statsCountries: 'Länder mit mindestens 10 Uhren',
    statsCountriesList: 'Länder',
    statsApprox: 'ungefähr',
    statsMore: '+{n} weitere',
    statsAsOf: 'Stand: ',
    statsAsOfTail: ' · täglich aktualisiert · ohne Personendaten',
    featuresLabel: 'Funktionen',
    featuresHeading: 'Was Windsports kann',
    moreHeading: 'Ausserdem',
    // Shop section after the features (Story 3.3, EXPERIENCE.md «Shop-Teaser»); intro in the operator's first person.
    shopHeading: 'Teile fürs Brett',
    shopIntro: 'Neben Windsports entwickle ich 3D-Druckteile und teste sie selbst auf dem Wasser.',
    storeLabel: 'Connect IQ Store',
    storeHeading: 'Windsports auf deine Uhr',
    storeText: 'Gratis im Connect IQ Store. Installieren, Sportart wählen, aufs Wasser.',
    homeLabel: 'Digital Universe',
    homeHeading: 'Mehr aus dem Labor',
    homeText: 'Windsports ist ein Projekt von Digital Universe. Auf der Hauptseite findest du die anderen Bereiche.',
    homeLink: 'Zur Hauptseite',
  },
  en: {
    title: 'Windsports',
    description:
      'Windsports is an app for Garmin watches: speed, best 100 m and 500 m, jibes and sessions for windsurfing, foiling and kiting.',
    pill: 'Garmin app for windsurfers and foilers',
    headingBefore: 'Your speed on the water, ',
    headingHighlight: 'right on your watch',
    headingAfter: '.',
    intro:
      'Windsports records your session on your Garmin watch: speed, best runs, jibes and distance. Afterwards you find everything in Garmin Connect.',
    storeButton: 'Open in the Connect IQ Store',
    statsHeading: 'Windsports in numbers',
    statsWatches: 'watches use Windsports',
    statsSessions: 'sessions recorded',
    statsCountries: 'countries with at least 10 watches',
    statsCountriesList: 'Countries',
    statsApprox: 'about',
    statsMore: '+{n} more',
    statsAsOf: 'As of ',
    statsAsOfTail: ' · updated daily · no personal data',
    featuresLabel: 'Features',
    featuresHeading: 'What Windsports does',
    moreHeading: 'Also',
    shopHeading: 'Parts for your board',
    shopIntro: 'Besides Windsports I design 3D-printed parts and test them on the water myself.',
    storeLabel: 'Connect IQ Store',
    storeHeading: 'Get Windsports on your watch',
    storeText: 'Free in the Connect IQ Store. Install, pick your sport, go out on the water.',
    homeLabel: 'Digital Universe',
    homeHeading: 'More from the lab',
    homeText: 'Windsports is a Digital Universe project. The home page shows the other areas.',
    homeLink: 'Go to the home page',
  },
} as const satisfies Record<Lang, Record<string, string>>;

/** Line icons of the features, shared by cards and rows (24px grid, 2px stroke, round caps; BRAND.md «Symbole»). */
export type FeatureIcon = 'speed' | 'trophy' | 'jibe' | 'lap' | 'map' | 'clock' | 'activity' | 'connect' | 'settings';

export interface Screenshot {
  /**
   * Imported image per language from src/assets/windsports/, served through the Astro image
   * pipeline from the own domain. Without a German screenshot the English one is used.
   */
  readonly src: Record<Lang, ImageMetadata>;
  /** Alternative text in both languages, never empty. */
  readonly alt: Record<Lang, string>;
}

export interface Feature {
  readonly id: string;
  readonly icon: FeatureIcon;
  readonly title: Record<Lang, string>;
  readonly text: Record<Lang, string>;
  /**
   * Screenshot on the real watch, delivered by the operator (OQ-6). With it the feature is a card
   * among the views; without it the feature appears as a row under «Ausserdem» (splitFeatures).
   */
  readonly screenshot?: Screenshot;
}

export const features: readonly Feature[] = [
  {
    id: 'speed',
    icon: 'speed',
    title: { de: 'Tempo im Blick', en: 'Speed at a glance' },
    screenshot: {
      src: { de: mainDe, en: mainEn },
      alt: {
        de: 'Hauptansicht auf der Garmin-Uhr: Geschwindigkeit, Puls, Dauer, Distanz mit Halsen und Max Speed',
        en: 'Main screen on the Garmin watch: speed, heart rate, duration, distance with jibes and max speed',
      },
    },
    text: {
      de: 'Die Hauptansicht zeigt dein Tempo gross, dazu Höchstgeschwindigkeit, Distanz, Puls und Dauer. Wartet die Uhr noch auf GPS, siehst du das sofort.',
      en: 'The main screen shows your speed in large digits, plus top speed, distance, heart rate and duration. If the watch is still waiting for GPS, you see it right away.',
    },
  },
  {
    id: 'best-runs',
    icon: 'trophy',
    title: { de: 'Bestwerte über 100 und 500 m', en: 'Best 100 m and 500 m' },
    // No screenshot yet: the delivered SimpleView shows an older version without 100/500 m.
    text: {
      de: 'Eine eigene Ansicht zeigt dein Tempo, die Höchstgeschwindigkeit und deine schnellsten 100 und 500 Meter der Session.',
      en: 'A separate screen shows your speed, your top speed and your fastest 100 m and 500 m of the session.',
    },
  },
  {
    id: 'jibes',
    icon: 'jibe',
    title: { de: 'Halsenzähler', en: 'Jibe counter' },
    text: {
      de: 'Windsports erkennt Halsen an deiner Fahrtrichtung und zählt sie. Jede Halse startet eine neue Runde, so vergleichst du deine Schläge danach in Garmin Connect.',
      en: 'Windsports detects jibes from your heading and counts them. Each jibe starts a new lap, so you can compare your runs in Garmin Connect afterwards.',
    },
  },
  {
    id: 'laps',
    icon: 'lap',
    title: { de: 'Runde per Taste', en: 'Laps at the push of a button' },
    text: {
      de: 'Ist der Halsenzähler aus, setzt du mit der Zurück-Taste selbst eine neue Runde, zum Beispiel für jeden Lauf.',
      en: 'With the jibe counter turned off, the back button starts a new lap, for example for each run.',
    },
  },
  {
    id: 'map',
    icon: 'map',
    title: { de: 'Karte', en: 'Map' },
    screenshot: {
      src: { de: map, en: map },
      alt: {
        de: 'Kartenansicht auf der Uhr: deine Position als Pfeil auf dem Wasser vor dem Ufer',
        en: 'Map screen on the watch: your position as an arrow on the water near the shore',
      },
    },
    text: {
      de: 'Die Kartenansicht zeigt dir, wo du gerade fährst. Du schaltest sie in den Einstellungen ein oder aus.',
      en: 'The map screen shows where you are riding. You can turn it on or off in the settings.',
    },
  },
  {
    id: 'time',
    icon: 'clock',
    title: { de: 'Uhrzeit und Dauer', en: 'Time and duration' },
    screenshot: {
      src: { de: timeDe, en: timeEn },
      alt: {
        de: 'Ansicht auf der Uhr mit Uhrzeit und Dauer der Session',
        en: 'Screen on the watch with the time of day and the session duration',
      },
    },
    text: {
      de: 'Uhrzeit und Dauer der Session in grosser Schrift, damit du weisst, wann du zurück an den Strand musst.',
      en: 'The time of day and the session duration in large digits, so you know when to head back to the beach.',
    },
  },
  {
    id: 'activity',
    icon: 'activity',
    title: { de: 'Deine Sportart', en: 'Your sport' },
    text: {
      de: 'Wähle Windsurfen, Windfoilen, Wingfoilen, Kitesurfen oder Kitefoilen. So erscheint deine Session mit der richtigen Sportart in Garmin Connect.',
      en: 'Choose windsurfing, windfoiling, wingfoiling, kitesurfing or kitefoiling. Your session then shows up in Garmin Connect with the right sport.',
    },
  },
  {
    id: 'garmin-connect',
    icon: 'connect',
    title: { de: 'Werte in Garmin Connect', en: 'Your values in Garmin Connect' },
    text: {
      de: 'Halsen, Höchstgeschwindigkeit und deine Bestwerte über 100 und 500 Meter speichert Windsports in der Aktivität. Du findest sie in der Zusammenfassung in Garmin Connect.',
      en: 'Windsports saves your jibes, top speed and best 100 m and 500 m in the activity. You find them in the activity summary in Garmin Connect.',
    },
  },
  {
    id: 'settings',
    icon: 'settings',
    title: { de: 'Einheit, Hintergrund, Touch-Sperre', en: 'Unit, background, touch lock' },
    screenshot: {
      src: { de: settingsDe, en: settingsEn },
      alt: {
        de: 'Einstellungen auf der Uhr: Einheit Knoten und schwarzer Hintergrund',
        en: 'Settings on the watch: knots as unit and black background',
      },
    },
    text: {
      de: 'Tempo in km/h oder Knoten, schwarzer oder weisser Hintergrund. Während der Aufzeichnung ist der Touchscreen gesperrt, damit Wasser nichts verstellt.',
      en: 'Speed in km/h or knots, black or white background. While recording, the touchscreen is locked so water cannot change anything.',
    },
  },
];

/**
 * Splits the features by the field `screenshot` (E02-REQ-22, E02-REQ-23): views with a
 * screenshot become cards, all others rows under «Ausserdem». Both groups keep the order of the
 * list, so a feature that gets a screenshot later moves from the rows to the cards by itself.
 */
export function splitFeatures(list: readonly Feature[]): { views: Feature[]; more: Feature[] } {
  return {
    views: list.filter((feature) => feature.screenshot),
    more: list.filter((feature) => !feature.screenshot),
  };
}
