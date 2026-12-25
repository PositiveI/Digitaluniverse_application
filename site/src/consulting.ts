// Texts of the consulting microsite Enterprise Architektur (E03), one source for the page and the tests.
// German addresses the reader with «Sie» (BRAND.md), the consultant writes in the first person.
// Facts about the operator that are not delivered yet contain PLATZHALTER; the release check
// (npm run check:release -w site) blocks the deploy to www while any of them is in the build.
import { consultingSlugs, type Lang } from './i18n';
import { operator } from './imprint';

/** Path of the microsite, e.g. '/de/enterprise-architektur/'. */
export function consultingPath(lang: Lang): string {
  return `/${lang}/${consultingSlugs[lang]}/`;
}

/**
 * A reference project. Set `client` only with the client's written approval (E03-REQ-18);
 * without it the page shows industry and task only.
 */
export interface Reference {
  readonly industry: Record<Lang, string>;
  readonly task: Record<Lang, string>;
  readonly client?: string;
}

/** One line per reference: «Kunde · Branche · Aufgabe», or «Branche · Aufgabe» without approval. */
export function referenceLine(reference: Reference, lang: Lang): string {
  const client = reference.client?.trim();
  return [client, reference.industry[lang], reference.task[lang]].filter((part) => part).join(' · ');
}

export const references: readonly Reference[] = [
  {
    industry: { de: 'PLATZHALTER Branche', en: 'PLATZHALTER industry' },
    task: { de: 'PLATZHALTER Aufgabe und Ergebnis', en: 'PLATZHALTER task and result' },
  },
  {
    industry: { de: 'PLATZHALTER Branche', en: 'PLATZHALTER industry' },
    task: { de: 'PLATZHALTER Aufgabe und Ergebnis', en: 'PLATZHALTER task and result' },
  },
  {
    industry: { de: 'PLATZHALTER Branche', en: 'PLATZHALTER industry' },
    task: { de: 'PLATZHALTER Aufgabe und Ergebnis', en: 'PLATZHALTER task and result' },
  },
];

/**
 * True while no real portrait is delivered (E03-REQ-17): the page shows
 * src/assets/portrait-placeholder.svg, marked PLATZHALTER. Once the photo is there, replace the
 * import in Consulting.astro, set this to false and give the alt texts below the real description.
 */
export const portraitPending = true;

export interface Step {
  /** Diagram label, upper case, JetBrains Mono. */
  readonly label: string;
  readonly text: string;
}

export interface Fact {
  readonly term: string;
  readonly value: string;
}

export interface ConsultingTexts {
  readonly title: string;
  readonly description: string;
  readonly pill: string;
  readonly heading: string;
  readonly intro: string;
  readonly cta: string;
  readonly approachLabel: string;
  readonly approachHeading: string;
  readonly approachText: string;
  readonly diagramLabel: string;
  readonly diagramCaption: string;
  readonly diagramLoop: string;
  readonly steps: readonly Step[];
  readonly personLabel: string;
  readonly personHeading: string;
  readonly name: string;
  readonly role: string;
  readonly profile: string;
  readonly builder: string;
  readonly labLink: string;
  readonly portraitAlt: string;
  readonly experienceLabel: string;
  readonly experienceHeading: string;
  readonly experience: readonly Fact[];
  readonly referencesLabel: string;
  readonly referencesHeading: string;
  readonly referencesText: string;
  readonly contactLabel: string;
  readonly contactHeading: string;
  readonly contactText: string;
  readonly contactFallback: string;
}

export const consulting: Record<Lang, ConsultingTexts> = {
  de: {
    title: 'Enterprise Architektur',
    description:
      'Beratung in Enterprise Architektur für IT-Leitungen: vom Zielbild über die Plattformwahl bis zum stabilen Betrieb. Kontakt per E-Mail.',
    pill: 'Beratung für IT-Leitungen',
    heading: 'Enterprise Architektur, vom Zielbild bis zum stabilen Betrieb.',
    intro:
      'Ich unterstütze Sie dabei, ein klares Zielbild zu finden, die passende Plattform zu wählen und Ihre Systeme stabil zu betreiben.',
    cta: 'E-Mail schreiben',
    approachLabel: 'Vorgehen',
    approachHeading: 'Vom Ist-Zustand zum stabilen Betrieb',
    approachText:
      'Die Beratung folgt einem durchgehenden Weg. Wo Sie einsteigen, hängt davon ab, wo Ihr Vorhaben heute steht.',
    diagramLabel:
      'Ablauf der Beratung: Ist-Zustand, Zielbild, Plattformwahl, Umsetzung, Betrieb. Der Betrieb liefert den nächsten Ist-Zustand.',
    diagramCaption: 'Fünf Schritte, Ende zu Ende. Der Betrieb liefert den Ausgangspunkt für die nächste Runde.',
    diagramLoop: 'NÄCHSTE RUNDE',
    steps: [
      { label: 'IST-ZUSTAND', text: 'Systeme, Abhängigkeiten und Schmerzpunkte sichtbar machen.' },
      { label: 'ZIELBILD', text: 'Festhalten, wohin sich die Landschaft entwickeln soll, und warum.' },
      { label: 'PLATTFORMWAHL', text: 'Optionen mit Ihren Kriterien vergleichen und begründet entscheiden.' },
      { label: 'UMSETZUNG', text: 'Den Weg in Etappen schneiden, die einzeln Nutzen bringen.' },
      { label: 'BETRIEB', text: 'Dafür sorgen, dass das Ergebnis stabil läuft und betreibbar bleibt.' },
    ],
    personLabel: 'Person',
    personHeading: 'Wer berät',
    name: operator.name,
    role: 'PLATZHALTER Rolle und Schwerpunkt',
    profile: 'PLATZHALTER Kurzprofil: Werdegang, Schwerpunkte und wofür Sie mich holen.',
    builder:
      'Neben der Beratung baue ich im Labor von Digital Universe selbst: Garmin-Apps und 3D-Druckteile. Ich konzipiere nicht nur, ich baue auch.',
    labLink: 'Zum Labor von Digital Universe',
    portraitAlt: `PLATZHALTER Porträt von ${operator.name}`,
    experienceLabel: 'Erfahrung',
    experienceHeading: 'Erfahrung',
    experience: [
      { term: 'Jahre', value: 'PLATZHALTER Jahre in Enterprise Architektur' },
      { term: 'Branchen', value: 'PLATZHALTER Branchen' },
      { term: 'Schwerpunkte', value: 'PLATZHALTER Schwerpunkte' },
    ],
    referencesLabel: 'Referenzen',
    referencesHeading: 'Referenzen',
    referencesText:
      'Kundennamen nenne ich nur mit schriftlicher Freigabe. Ohne Freigabe stehen hier Branche und Aufgabe.',
    contactLabel: 'Kontakt',
    contactHeading: 'Kontakt',
    contactText: 'Schreiben Sie mir kurz, worum es geht und wo Ihr Vorhaben heute steht.',
    contactFallback: 'Öffnet sich kein Mailprogramm, erreichen Sie mich unter dieser Adresse:',
  },
  en: {
    title: 'Enterprise architecture',
    description:
      'Enterprise architecture consulting for IT leaders: from the target state and the choice of platform to stable operations. Contact by e-mail.',
    pill: 'Consulting for IT leaders',
    heading: 'Enterprise architecture, from target state to stable operations.',
    intro: 'I help you define a clear target state, choose the right platform and run your systems reliably.',
    cta: 'Send an e-mail',
    approachLabel: 'Approach',
    approachHeading: 'From current state to stable operations',
    approachText:
      'The consulting follows one continuous path. Where you join depends on where your project stands today.',
    diagramLabel:
      'Consulting path: current state, target state, platform choice, implementation, operations. Operations deliver the next current state.',
    diagramCaption: 'Five steps, end to end. Operations deliver the starting point for the next round.',
    diagramLoop: 'NEXT ROUND',
    steps: [
      { label: 'CURRENT STATE', text: 'Make systems, dependencies and pain points visible.' },
      { label: 'TARGET STATE', text: 'Agree where the landscape should go, and why.' },
      { label: 'PLATFORM', text: 'Compare the options against your criteria and decide with reasons.' },
      { label: 'IMPLEMENTATION', text: 'Cut the way into stages that each deliver value.' },
      { label: 'OPERATIONS', text: 'Make sure the result runs reliably and stays operable.' },
    ],
    personLabel: 'Person',
    personHeading: 'Who advises you',
    name: operator.name,
    role: 'PLATZHALTER role and focus',
    profile: 'PLATZHALTER short profile: career, focus and what you can bring me in for.',
    builder:
      'Besides consulting, I build things myself in the Digital Universe lab: Garmin apps and 3D-printed parts. I do not only design, I also build.',
    labLink: 'Visit the Digital Universe lab',
    portraitAlt: `PLATZHALTER portrait of ${operator.name}`,
    experienceLabel: 'Experience',
    experienceHeading: 'Experience',
    experience: [
      { term: 'Years', value: 'PLATZHALTER years in enterprise architecture' },
      { term: 'Industries', value: 'PLATZHALTER industries' },
      { term: 'Focus', value: 'PLATZHALTER focus areas' },
    ],
    referencesLabel: 'References',
    referencesHeading: 'References',
    referencesText: 'I name clients only with their written approval. Without it, this list shows industry and task.',
    contactLabel: 'Contact',
    contactHeading: 'Contact',
    contactText: 'Write me a short note on what it is about and where your project stands today.',
    contactFallback: 'If no e-mail program opens, you can reach me at this address:',
  },
};
