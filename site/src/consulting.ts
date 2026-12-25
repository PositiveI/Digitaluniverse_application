// Texts of the consulting microsite Enterprise Architektur (E03), one source for the page and the tests.
// German addresses the reader with «Sie» (BRAND.md), the consultant writes in the first person.
// Contents come from the epic PRD (Product specifics, E03-REQ-21 to -34): services, profile, experience,
// credentials and references, anonymised; the current employer appears only as «a telecommunications
// company in Switzerland», without periods or years. Lists are shared by both languages, so DE and EN
// always show the same entries in the same order (E03-REQ-28).
// Name and portrait are not delivered yet and contain PLATZHALTER; the release check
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

const telecom: Record<Lang, string> = { de: 'Telekommunikation', en: 'Telecommunications' };
const federal: Record<Lang, string> = { de: 'Bundesverwaltung', en: 'Swiss federal administration' };

/** 13 references (E03-REQ-24, -25), enterprise architecture first (E03-REQ-23), all without client names. */
export const references: readonly Reference[] = [
  {
    industry: telecom,
    task: {
      de: 'Applikationslandschaft als Architekturmodell: Transparenz über Abhängigkeiten, Business Continuity und Kosten je Applikation',
      en: 'Application landscape as an architecture model: transparency on dependencies, business continuity and cost per application',
    },
  },
  {
    industry: telecom,
    task: {
      de: 'Redesign und Ablösung der OSS/BSS-Landschaft: Lead-Architektur, Umsetzungsplan, KI-gestützte Begleitung',
      en: 'Redesign and replacement of the OSS/BSS landscape: lead architecture, implementation plan, AI-supported delivery',
    },
  },
  {
    industry: telecom,
    task: {
      de: 'Integration eines Kundendienstsystems aus der Cloud (AWS): Lösungsarchitektur',
      en: 'Integration of a cloud customer service system (AWS): solution architecture',
    },
  },
  {
    industry: telecom,
    task: {
      de: 'Zentrales Single Sign-on für Endkunden auf OAuth 2.0: Architektur und Umsetzung',
      en: 'Central single sign-on for customers on OAuth 2.0: architecture and delivery',
    },
  },
  {
    industry: federal,
    task: {
      de: 'Elektronische Geschäftsverwaltung und Büroautomation: Projektleitung und technische Architektur',
      en: 'Electronic records management and office automation: project management and technical architecture',
    },
  },
  {
    industry: federal,
    task: {
      de: 'Plattform für den sicheren Datenaustausch zwischen Behörden: Projektleitung für die Kommunikationsschicht',
      en: 'Platform for secure data exchange between authorities: project management for the communication layer',
    },
  },
  {
    industry: { de: 'Bundesverwaltung, Aussenbeziehungen', en: 'Swiss federal administration, foreign affairs' },
    task: {
      de: 'Weltweit eingesetzte Verwaltung der Auslandschweizer: Projektleitung, Applikationsdesign und Führung des Entwicklungsteams',
      en: 'Worldwide administration of Swiss citizens abroad: project management, application design and team lead',
    },
  },
  {
    industry: { de: 'Kantonspolizei', en: 'Cantonal police' },
    task: {
      de: 'Elektronische Hotelkontrolle: Systemarchitektur und Projektleitung',
      en: 'Electronic hotel registration control: system architecture and project management',
    },
  },
  {
    industry: { de: 'Bundesbehörde', en: 'Federal authority' },
    task: {
      de: 'Besuchermanagement: Projektleitung, Software-Architektur und Umsetzung',
      en: 'Visitor management: project management, software architecture and delivery',
    },
  },
  {
    industry: { de: 'Sozialversicherung', en: 'Social insurance' },
    task: {
      de: 'Freiwillige AHV für Auslandschweizer: Projektleitung und Koordination zwischen drei Partnern',
      en: 'Voluntary old-age insurance for Swiss abroad: project management and coordination of three partners',
    },
  },
  {
    industry: federal,
    task: {
      de: 'Dokumentenmanagement: Projektleitung und Koordination mit dem Hersteller',
      en: 'Document management: project management and coordination with the vendor',
    },
  },
  {
    industry: { de: 'Post und Logistik', en: 'Postal and logistics' },
    task: {
      de: 'Definition und Aufbau einer E-Commerce-Lösung',
      en: 'Definition and set-up of an e-commerce solution',
    },
  },
  {
    industry: { de: 'Industrie, Handel und Reparaturbetriebe', en: 'Manufacturing, trade and repair' },
    task: {
      de: 'Eigene ERP-Software: Geschäftsführung und Einführungsprojekte in der Schweiz und in Deutschland',
      en: 'Own ERP software: managing director and roll-out projects in Switzerland and Germany',
    },
  },
];

/**
 * A service (E03-REQ-21): name, benefit for the client and approach in one sentence each.
 * `steps` are indexes into `consulting[lang].steps`, the diagram steps the service belongs to.
 */
export interface Service {
  readonly id: string;
  readonly title: Record<Lang, string>;
  readonly benefit: Record<Lang, string>;
  readonly approach: Record<Lang, string>;
  readonly steps: readonly number[];
}

export const services: readonly Service[] = [
  {
    id: 'L1',
    title: { de: 'Applikationslandschaft und Zielbild', en: 'Application landscape and target state' },
    benefit: {
      de: 'Sie sehen, welche Systeme Sie haben, was sie kosten und wohin sich die Landschaft entwickeln soll.',
      en: 'You see which systems you have, what they cost and where the landscape should go.',
    },
    approach: {
      de: 'Ich erfasse die Landschaft in einem Architekturmodell und leite mit Ihnen das Zielbild und die Schritte dorthin ab.',
      en: 'I map the landscape in an architecture model and derive the target state and the steps to get there with you.',
    },
    steps: [0, 1],
  },
  {
    id: 'L2',
    title: { de: 'Plattformwahl und Architektur-Entscheide', en: 'Platform choice and architecture decisions' },
    benefit: {
      de: 'Ihre Geschäftsleitung entscheidet auf einer klaren, begründeten Grundlage.',
      en: 'Your executive board decides on a clear, reasoned basis.',
    },
    approach: {
      de: 'Ich vergleiche die Optionen mit Ihren Kriterien und halte Entscheid und Begründung fest.',
      en: 'I compare the options against your criteria and record the decision and its reasons.',
    },
    steps: [2],
  },
  {
    id: 'L3',
    title: { de: 'Architektur in Projekten', en: 'Architecture in projects' },
    benefit: {
      de: 'Ihr Vorhaben bekommt eine tragfähige Lösungsarchitektur oder eine unabhängige Zweitmeinung.',
      en: 'Your project gets a sound solution architecture or an independent second opinion.',
    },
    approach: {
      de: 'Ich arbeite im Projekt mit, von der Integration bis zur Einführung, auch für Systeme aus der Cloud.',
      en: 'I work inside the project, from integration to roll-out, also for cloud systems.',
    },
    steps: [3],
  },
  {
    id: 'L4',
    title: { de: 'Modernisierung gewachsener Kernsysteme', en: 'Modernising core systems' },
    benefit: {
      de: 'Sie lösen gewachsene Kernsysteme in Etappen ab, die einzeln Nutzen bringen.',
      en: 'You replace grown core systems in stages that each deliver value.',
    },
    approach: {
      de: 'Ich erstelle den Umsetzungsplan und begleite die Umsetzung, auch mit KI-Unterstützung.',
      en: 'I create the implementation plan and support the delivery, also with AI.',
    },
    steps: [3, 4],
  },
];

/** A station of the experience (E03-REQ-22): role and industry, enterprise architecture first (E03-REQ-23). */
export interface Station {
  readonly role: Record<Lang, string>;
  readonly industry: Record<Lang, string>;
  readonly text: Record<Lang, string>;
}

/** «Rolle · Branche» of a station. */
export function stationLine(station: Station, lang: Lang): string {
  return `${station.role[lang]} · ${station.industry[lang]}`;
}

export const stations: readonly Station[] = [
  {
    role: { de: 'Enterprise Architekt', en: 'Enterprise architect' },
    industry: telecom,
    text: {
      de: 'Verantwortung für die Applikationslandschaft, Unterstützung der Geschäftsleitung, Architektur in Projekten.',
      en: 'Responsible for the application landscape, support for the executive board, architecture in projects.',
    },
  },
  {
    role: { de: 'Teamleiter Softwareentwicklung', en: 'Team lead software development' },
    industry: telecom,
    text: {
      de: 'Aufbau des Teams von 3 auf 10 Personen, Einführung von Scrum, Software-Architektur des OSS/BSS.',
      en: 'Grew the team from 3 to 10 people, introduced Scrum, software architecture of the OSS/BSS.',
    },
  },
  {
    role: { de: 'Projektleiter und Leiter Softwareentwicklung', en: 'Project manager and head of software development' },
    industry: {
      de: 'Informatik-Dienstleister für die öffentliche Verwaltung',
      en: 'IT service provider for the public administration',
    },
    text: {
      de: 'Projektleitung, Business-Analyse, Software-Architektur, Scrum Master.',
      en: 'Project management, business analysis, software architecture, Scrum Master.',
    },
  },
  {
    role: { de: 'Geschäftsführer', en: 'Managing director' },
    industry: { de: 'eigene Softwarefirma für ERP', en: 'own ERP software company' },
    text: {
      de: 'Einführungsprojekte in der Schweiz und in Deutschland, Analyse, Architektur und Umsetzung.',
      en: 'Roll-out projects in Switzerland and Germany, analysis, architecture and delivery.',
    },
  },
];

/** Certificates (E03-REQ-32), same names in both languages, without years. */
export const credentials: readonly string[] = ['Certified Scrum Master', 'HERMES Swiss Project Team Professional'];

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
  readonly servicesLabel: string;
  readonly servicesHeading: string;
  /** Lead of the step line of a service card, upper case like the diagram labels. */
  readonly servicesSteps: string;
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
  /** The only duration on the page (E03-REQ-34). */
  readonly experienceYears: string;
  readonly stationsHeading: string;
  /** Heading of the facts and credentials below the stations. */
  readonly factsHeading: string;
  /** Industries, focus and education (E03-REQ-30). */
  readonly experience: readonly Fact[];
  readonly credentialsTerm: string;
  readonly referencesLabel: string;
  readonly referencesHeading: string;
  readonly referencesText: string;
  readonly contactLabel: string;
  readonly contactHeading: string;
  readonly contactText: string;
  readonly contactFallback: string;
  /** Subject of the mailto link (E03-REQ-33). */
  readonly contactSubject: string;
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
      'Die Beratung folgt einem durchgehenden Weg. Wo Sie einsteigen, hängt davon ab, wo Ihr Vorhaben heute steht. Damit Ihre Teams das Ergebnis umsetzen und betreiben können, helfe ich auch beim Aufbau von Teams und Abläufen, zum Beispiel mit Scrum.',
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
    servicesLabel: 'Leistungen',
    servicesHeading: 'Leistungen',
    servicesSteps: 'IM ABLAUF',
    personLabel: 'Person',
    personHeading: 'Wer berät',
    name: operator.name,
    role: 'Enterprise Architekt · Applikationslandschaft, Zielbild und Umsetzung',
    profile:
      'Ich arbeite als Enterprise Architekt für ein Telekommunikationsunternehmen in der Schweiz und bin dort für die Applikationslandschaft verantwortlich. Ich unterstütze die Geschäftsleitung bei strategischen Entscheiden und erarbeite Architekturlösungen in Projekten. Davor habe ich eine Softwareentwicklung aufgebaut und geleitet, Projekte für die Bundesverwaltung geführt und eine eigene Softwarefirma geleitet. Holen Sie mich, wenn Ihre Landschaft ein Zielbild braucht oder ein grosses Vorhaben eine unabhängige Architektursicht.',
    builder:
      'Neben der Beratung baue ich im Labor von Digital Universe selbst: Garmin-Apps und 3D-Druckteile. Ich konzipiere nicht nur, ich baue auch.',
    labLink: 'Zum Labor von Digital Universe',
    portraitAlt: `PLATZHALTER Porträt von ${operator.name}`,
    experienceLabel: 'Erfahrung',
    experienceHeading: 'Erfahrung',
    experienceYears: 'Über fünf Jahre als Enterprise Architekt',
    stationsHeading: 'Stationen',
    factsHeading: 'Überblick',
    experience: [
      { term: 'Branchen', value: 'Telekommunikation, öffentliche Verwaltung, Industrie, Handel und Service (ERP)' },
      { term: 'Schwerpunkte', value: 'Applikationslandschaft und Zielbild, OSS/BSS, Integration und Cloud, Projektleitung' },
      { term: 'Ausbildung', value: 'Software-Ingenieur HTL/NDS, Ingenieur FH Mikrotechnik' },
    ],
    credentialsTerm: 'Belege',
    referencesLabel: 'Referenzen',
    referencesHeading: 'Referenzen',
    referencesText:
      'Kundennamen nenne ich nur mit schriftlicher Freigabe. Ohne Freigabe stehen hier Branche und Aufgabe.',
    contactLabel: 'Kontakt',
    contactHeading: 'Kontakt',
    contactText: 'Schreiben Sie mir kurz, worum es geht und wo Ihr Vorhaben heute steht.',
    contactFallback: 'Öffnet sich kein Mailprogramm, erreichen Sie mich unter dieser Adresse:',
    contactSubject: 'Anfrage Enterprise Architektur',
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
      'The consulting follows one continuous path. Where you join depends on where your project stands today. So that your teams can deliver and run the result, I also help to set up teams and ways of working, for example with Scrum.',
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
    servicesLabel: 'Services',
    servicesHeading: 'Services',
    servicesSteps: 'IN THE PATH',
    personLabel: 'Person',
    personHeading: 'Who advises you',
    name: operator.name,
    role: 'Enterprise architect · application landscape, target state and delivery',
    profile:
      'I work as an enterprise architect for a telecommunications company in Switzerland and am responsible for its application landscape. I support the executive board in strategic decisions and design architecture solutions in projects. Before that, I built up and led a software development team, managed projects for the Swiss federal administration and ran my own software company. Bring me in when your landscape needs a target state or a large project needs an independent architecture view.',
    builder:
      'Besides consulting, I build things myself in the Digital Universe lab: Garmin apps and 3D-printed parts. I do not only design, I also build.',
    labLink: 'Visit the Digital Universe lab',
    portraitAlt: `PLATZHALTER portrait of ${operator.name}`,
    experienceLabel: 'Experience',
    experienceHeading: 'Experience',
    experienceYears: 'Over five years as an enterprise architect',
    stationsHeading: 'Roles',
    factsHeading: 'Overview',
    experience: [
      { term: 'Industries', value: 'Telecommunications, public administration, manufacturing, trade and service (ERP)' },
      { term: 'Focus', value: 'Application landscape and target state, OSS/BSS, integration and cloud, project management' },
      { term: 'Education', value: 'Software engineer HTL/NDS (postgraduate), engineer FH in microtechnology' },
    ],
    credentialsTerm: 'Certificates',
    referencesLabel: 'References',
    referencesHeading: 'References',
    referencesText: 'I name clients only with their written approval. Without it, this list shows industry and task.',
    contactLabel: 'Contact',
    contactHeading: 'Contact',
    contactText: 'Write me a short note on what it is about and where your project stands today.',
    contactFallback: 'If no e-mail program opens, you can reach me at this address:',
    contactSubject: 'Enquiry enterprise architecture',
  },
};

/** Contact link with the subject of the page language prefilled (E03-REQ-04, -33). */
export function consultingMailto(lang: Lang): string {
  return `mailto:${operator.email}?subject=${encodeURIComponent(consulting[lang].contactSubject)}`;
}
