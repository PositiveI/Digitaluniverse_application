// The three areas of the home page (E01-REQ-09). A card links only when its target is live
// (E01-REQ-10); otherwise it is no link and says the target follows (E01-REQ-11).
// The microsites (E02, E03) and the shop (E04) go live by setting `href` here.
// The home page renders visibleAreas(): the switch DU_EA (features.ts) hides the card Enterprise Architektur.
import { eaEnabled } from './features';
import { ui, type Lang } from './i18n';

/** Kind of target: decides between «Zur Seite» / «Seite folgt» and «Zum Shop» / «Shop folgt». */
export type AreaKind = 'page' | 'shop';

/** Line icons (24px grid, 2px stroke, round caps; BRAND.md «Symbole»). */
export type AreaIcon = 'watch' | 'part' | 'architecture';

export interface Area {
  readonly id: string;
  readonly icon: AreaIcon;
  readonly kind: AreaKind;
  readonly title: Record<Lang, string>;
  readonly text: Record<Lang, string>;
  /** Target per language, set only once it is live. Never empty or '#'. */
  readonly href?: Record<Lang, string>;
}

export const areas: readonly Area[] = [
  {
    id: 'garmin-apps',
    icon: 'watch',
    kind: 'page',
    title: { de: 'Garmin-Apps', en: 'Garmin apps' },
    text: {
      de: 'Windsports – Tempo, Distanz und Sessions für Windsurfer und Foiler direkt auf der Uhr.',
      en: 'Windsports – speed, distance and sessions for windsurfers and foilers, right on the watch.',
    },
    // E02-REQ-05: the microsite Windsports is live.
    href: { de: '/de/windsports/', en: '/en/windsports/' },
  },
  {
    id: '3d-druckteile',
    icon: 'part',
    kind: 'shop',
    title: { de: '3D-Druckteile', en: '3D-printed parts' },
    text: {
      de: 'EBike Chain Butler, SUP Board Lock, Windsurf Nose Guard und mehr – entworfen und selbst getestet.',
      en: 'EBike Chain Butler, SUP Board Lock, Windsurf Nose Guard and more – designed and tested in real use.',
    },
    // E04-REQ-35: the shop is live (Story 2.3, go-live on www behind the release gate).
    href: { de: '/de/shop/', en: '/en/shop/' },
  },
  {
    id: 'enterprise-architektur',
    icon: 'architecture',
    kind: 'page',
    title: { de: 'Enterprise Architektur', en: 'Enterprise architecture' },
    text: {
      de: 'Beratung für IT-Leitungen: vom Zielbild über die Plattformwahl bis zum stabilen Betrieb.',
      en: 'Consulting for IT leaders: from the target architecture and the choice of platform to stable operations.',
    },
    // E03-REQ-15: the microsite Enterprise Architektur is linked.
    href: { de: '/de/enterprise-architektur/', en: '/en/enterprise-architecture/' },
  },
];

/** Id of the card of the consulting microsite Enterprise Architektur (E03). */
export const EA_AREA_ID = 'enterprise-architektur';

/** Areas shown on the home page: all of them, without Enterprise Architektur while DU_EA=off. */
export function visibleAreas(): readonly Area[] {
  return eaEnabled() ? areas : areas.filter((area) => area.id !== EA_AREA_ID);
}

export interface AreaStatus {
  /** Link target; absent while the target is not live. */
  readonly href?: string;
  /** Status line of the card. */
  readonly label: string;
}

/** Link and status line of an area card in the given language. */
export function areaStatus(area: Area, lang: Lang): AreaStatus {
  const href = area.href?.[lang]?.trim();
  const live = href !== undefined && href !== '' && href !== '#';
  const t = ui[lang];
  if (live) return { href, label: area.kind === 'shop' ? t.areaLiveShop : t.areaLivePage };
  return { label: area.kind === 'shop' ? t.areaSoonShop : t.areaSoonPage };
}
