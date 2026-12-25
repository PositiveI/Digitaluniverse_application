// E03-REQ-15, -18, -21 to -34: contents of the consulting microsite Enterprise Architektur.
// Data in src/consulting.ts and the built pages /de/enterprise-architektur/ and /en/enterprise-architecture/.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { areaStatus, areas } from '../src/areas';
import { eaEnabled } from '../src/features';
import {
  consulting,
  consultingMailto,
  consultingPath,
  credentials,
  referenceLine,
  references,
  services,
  stationLine,
  stations,
} from '../src/consulting';
import { type Lang } from '../src/i18n';
import { operator } from '../src/imprint';

const langs = ['de', 'en'] as const;
const dist = fileURLToPath(new URL('../dist', import.meta.url));

/**
 * No company name with a legal form may reach the page or the data. The client names of the PRD's
 * internal source column are deliberately not repeated here: this repository is public.
 */
const COMPANY_FORM = /(?<![\p{L}\p{N}])(AG|GmbH|SA|Sàrl|Ltd|Inc)(?![\p{L}\p{N}])/u;
/** Swiss telecom providers; the employer appears only as «a telecommunications company in Switzerland». */
const TELECOM_NAMES = ['Swisscom', 'Sunrise', 'Salt', 'UPC', 'Quickline', 'Init7'];

const word = (term: string, flags = '') =>
  new RegExp(`(?<![\\p{L}\\p{N}])${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, `u${flags}`);

/** Visible and assistive text: text nodes plus alt and aria-label values, entities of «&» decoded. */
const visible = (html: string) => {
  const attrs = [...html.matchAll(/\s(?:alt|aria-label)="([^"]*)"/g)].map((m) => m[1]);
  return [html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' '), ...attrs]
    .join(' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ');
};

/** All texts of one language in the data, without name and portrait alt text. */
function dataTexts(lang: Lang): string[] {
  const { name, portraitAlt, steps, experience, ...rest } = consulting[lang];
  void name;
  void portraitAlt;
  return [
    ...Object.values(rest),
    ...steps.flatMap((s) => [s.label, s.text]),
    ...experience.flatMap((f) => [f.term, f.value]),
    ...services.flatMap((s) => [s.title[lang], s.benefit[lang], s.approach[lang]]),
    ...stations.flatMap((s) => [s.role[lang], s.industry[lang], s.text[lang]]),
    ...credentials,
    ...references.map((r) => referenceLine(r, lang)),
  ];
}

describe('consulting data', () => {
  it('E03-REQ-21: four services L1–L4 with title, benefit, approach and valid diagram steps', () => {
    expect(services.map((s) => s.id)).toEqual(['L1', 'L2', 'L3', 'L4']);
    expect(services.map((s) => s.steps)).toEqual([[0, 1], [2], [3], [3, 4]]);
    for (const service of services) {
      for (const lang of langs) {
        for (const text of [service.title[lang], service.benefit[lang], service.approach[lang]]) {
          expect(text.trim(), service.id).not.toBe('');
        }
        for (const i of service.steps) expect(consulting[lang].steps[i]).toBeDefined();
      }
    }
  });

  it('E03-REQ-22/23: four stations with role and industry, enterprise architect first', () => {
    expect(stations).toHaveLength(4);
    expect(stationLine(stations[0], 'de')).toBe('Enterprise Architekt · Telekommunikation');
    expect(stationLine(stations[0], 'en')).toBe('Enterprise architect · Telecommunications');
    for (const station of stations) {
      for (const lang of langs) {
        expect(station.role[lang].trim()).not.toBe('');
        expect(station.industry[lang].trim()).not.toBe('');
        expect(station.text[lang].trim()).not.toBe('');
      }
    }
  });

  it('E03-REQ-18/24/25: 13 references without client, telecommunications first', () => {
    expect(references).toHaveLength(13);
    for (const reference of references) expect(reference.client).toBeUndefined();
    expect(references.slice(0, 4).map((r) => r.industry.de)).toEqual(Array(4).fill('Telekommunikation'));
    expect(references.slice(4).map((r) => r.industry.de)).not.toContain('Telekommunikation');
  });

  it('E03-REQ-32: the credentials', () => {
    expect(credentials).toEqual(['Certified Scrum Master', 'HERMES Swiss Project Team Professional']);
  });

  it('E03-REQ-33: the mailto link carries the encoded subject of the language', () => {
    expect(consultingMailto('de')).toBe('mailto:info@digitaluniverse.ch?subject=Anfrage%20Enterprise%20Architektur');
    expect(consultingMailto('en')).toBe('mailto:info@digitaluniverse.ch?subject=Enquiry%20enterprise%20architecture');
  });

  it('E03-REQ-27: PLATZHALTER only in name and portrait alt text', () => {
    for (const lang of langs) {
      for (const text of dataTexts(lang)) expect(text).not.toContain('PLATZHALTER');
      expect(consulting[lang].portraitAlt).toContain('PLATZHALTER');
      expect(consulting[lang].name).toBe(operator.name);
    }
  });

  it('E03-REQ-18/29: no client names and no telecom provider in the data', () => {
    for (const lang of langs) {
      const text = dataTexts(lang).join('\n');
      for (const name of TELECOM_NAMES) expect(text, name).not.toMatch(word(name));
      expect(text).not.toMatch(COMPANY_FORM);
    }
  });

  it('E03-REQ-23: no «ausgewählte Mandate» / «selected mandates», German without ß', () => {
    expect(dataTexts('de').join('\n')).not.toMatch(/ausgewählte\p{L}* Mandat/iu);
    expect(dataTexts('en').join('\n')).not.toMatch(/selected mandates/i);
    expect(dataTexts('de').join('\n')).not.toContain('ß');
  });

  it('E03-REQ-15: the area card links to the microsite', () => {
    const ea = areas.find((a) => a.id === 'enterprise-architektur')!;
    for (const lang of langs) expect(areaStatus(ea, lang).href).toBe(consultingPath(lang));
  });
});

describe('consulting microsite build', () => {
  if (!existsSync(dist)) {
    it('needs a build first', () => {
      throw new Error('site/dist is missing: run "npm run build" before the tests');
    });
    return;
  }

  // DU_EA=off (features.ts): the microsite is not built; build-output.test.ts checks that nothing refers to it.
  if (!eaEnabled()) {
    it('DU_EA=off: the microsite is not built', () => {
      for (const lang of langs) expect(existsSync(join(dist, ...consultingPath(lang).split('/').filter(Boolean)))).toBe(false);
    });
    return;
  }

  function page(path: string): string {
    const html = readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');
    return /<main\b[^>]*>([\s\S]*)<\/main>/.exec(html)?.[1] ?? '';
  }
  /** A section from its data-section attribute up to the next </section>. */
  function section(main: string, name: string): string {
    const start = main.indexOf(`data-section="${name}"`);
    expect(start, name).toBeGreaterThan(-1);
    return main.slice(start, main.indexOf('</section>', start));
  }
  const items = (fragment: string, attr: string) =>
    [...fragment.matchAll(new RegExp(`<li\\b[^>]*\\s${attr}(?:="[^"]*")?[^>]*>([\\s\\S]*?)</li>`, 'g'))].map((m) =>
      visible(m[1]).trim(),
    );
  const counts = (lang: Lang) => {
    const main = page(consultingPath(lang));
    return ['data-service', 'data-station', 'data-credential', 'data-reference'].map(
      (attr) => main.match(new RegExp(`<li\\b[^>]*\\s${attr}[\\s=>]`, 'g'))?.length ?? 0,
    );
  };

  for (const lang of langs) {
    const path = consultingPath(lang);
    const t = consulting[lang];

    it(`E03-REQ-21: ${path} shows the services right after the approach`, () => {
      const main = page(path);
      const order = [...main.matchAll(/data-section="([^"]+)"/g)].map((m) => m[1]);
      expect(order).toEqual(['approach', 'services', 'person', 'experience', 'references', 'contact']);
      const block = section(main, 'services');
      expect(block).toMatch(new RegExp(`<h2 id="services-${lang}"[^>]*>${lang === 'de' ? 'Leistungen' : 'Services'}</h2>`));
      const cards = [...block.matchAll(/<li\b[^>]*data-service="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)];
      expect(cards.map((c) => c[1])).toEqual(['L1', 'L2', 'L3', 'L4']);
      cards.forEach((card, i) => {
        const service = services[i];
        const text = visible(card[2]);
        expect(text).toContain(service.title[lang]);
        expect(text).toContain(service.benefit[lang]);
        expect(text).toContain(service.approach[lang]);
        expect(text).toContain(t.servicesSteps);
        for (const step of service.steps) expect(text).toContain(t.steps[step].label);
      });
    });

    it(`E03-REQ-21: ${path} has the sentence on teams in the approach`, () => {
      const sentence =
        lang === 'de'
          ? 'Damit Ihre Teams das Ergebnis umsetzen und betreiben können, helfe ich auch beim Aufbau von Teams und Abläufen, zum Beispiel mit Scrum.'
          : 'So that your teams can deliver and run the result, I also help to set up teams and ways of working, for example with Scrum.';
      expect(visible(section(page(path), 'approach'))).toContain(sentence);
    });

    it(`E03-REQ-22/23/30/32/34: ${path} shows duration, stations, education and credentials`, () => {
      const block = section(page(path), 'experience');
      const text = visible(block);
      expect(block).toMatch(/data-experience-years[^>]*>\s*(Über fünf Jahre als Enterprise Architekt|Over five years as an enterprise architect)\s*</);
      expect(text).toContain(lang === 'de' ? 'Über fünf Jahre als Enterprise Architekt' : 'Over five years as an enterprise architect');
      const rows = items(block, 'data-station');
      expect(rows).toHaveLength(4);
      rows.forEach((row, i) => {
        expect(row.startsWith(stationLine(stations[i], lang))).toBe(true);
        expect(row).toContain(stations[i].text[lang]);
      });
      expect(rows[0].startsWith(lang === 'de' ? 'Enterprise Architekt · ' : 'Enterprise architect · ')).toBe(true);
      expect(items(block, 'data-credential')).toEqual([
        'Certified Scrum Master',
        'HERMES Swiss Project Team Professional',
      ]);
      for (const fact of t.experience) expect(text).toContain(fact.value);
      if (lang === 'de') {
        expect(text).toContain('Software-Ingenieur HTL/NDS');
        expect(text).toContain('Ingenieur FH Mikrotechnik');
      }
    });

    it(`E03-REQ-23: ${path} shows role and profile, no «selected mandates»`, () => {
      const text = visible(section(page(path), 'person'));
      expect(text).toContain(t.role);
      expect(text).toContain(t.profile);
      expect(text).not.toMatch(/ausgewählte\p{L}* Mandat|selected mandates/iu);
    });

    it(`E03-REQ-18/24/25: ${path} lists 13 references «industry · task», telecommunications first`, () => {
      const block = section(page(path), 'references');
      const rows = items(block, 'data-reference');
      expect(rows).toEqual(references.map((r) => referenceLine(r, lang)));
      expect(rows).toHaveLength(13);
      for (const row of rows.slice(0, 4)) {
        expect(row.startsWith(lang === 'de' ? 'Telekommunikation · ' : 'Telecommunications · ')).toBe(true);
      }
    });

    it(`E03-REQ-18/29: ${path} names no client and no telecom provider, only the paraphrase`, () => {
      const text = visible(page(path));
      for (const name of TELECOM_NAMES) expect(text, name).not.toMatch(word(name));
      expect(text).not.toMatch(COMPANY_FORM);
      expect(text).toContain(lang === 'de' ? 'Telekommunikationsunternehmen in der Schweiz' : 'telecommunications company in Switzerland');
    });

    it(`E03-REQ-26: ${path} shows no private data`, () => {
      const main = page(path);
      const text = visible(main);
      expect(text).not.toMatch(/\+41|(?<!\d)0\d{2}[\s/]?\d{3}[\s]?\d{2}[\s]?\d{2}(?!\d)/);
      const mails = [...main.matchAll(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g)].map((m) => m[0]);
      expect(mails.length).toBeGreaterThan(0);
      for (const mail of mails) expect(mail).toBe('info@digitaluniverse.ch');
      expect(text).not.toMatch(/Geburtsdatum|geboren|Zivilstand|verheiratet|(?<!\p{L})ledig(?!\p{L})|Hobb/iu);
      expect(text).not.toMatch(/date of birth|(?<!\p{L})born(?!\p{L})|married|(?<!\p{L})single(?! sign-on)(?!\p{L})|hobb/iu);
    });

    it(`E03-REQ-27: ${path} has PLATZHALTER only in name and portrait`, () => {
      const main = page(path);
      const rest = visible(main).split(t.portraitAlt).join(' ').split(operator.name).join(' ');
      expect(rest).not.toContain('PLATZHALTER');
    });

    it(`E03-REQ-31: ${path} has no years and no «seit» / «since» in experience and references`, () => {
      const main = page(path);
      expect(visible(main)).not.toMatch(/(?<!\d)(19|20)\d{2}(?!\d)/);
      for (const name of ['experience', 'references']) {
        expect(visible(section(main, name))).not.toMatch(/(?<!\p{L})(seit|since)(?!\p{L})/iu);
      }
    });

    it(`E03-REQ-33: ${path} prefills the subject in the mailto button`, () => {
      const main = page(path);
      const button = /<a\b[^>]*class="[^"]*\bbutton-primary\b[^"]*"[^>]*>/.exec(main)?.[0] ?? '';
      const href = /href="([^"]*)"/.exec(button)?.[1];
      expect(href).toBe(`mailto:info@digitaluniverse.ch?subject=${encodeURIComponent(t.contactSubject)}`);
    });
  }

  it('E03-REQ-28: DE and EN show the same number of services, stations, credentials and references', () => {
    expect(counts('de')).toEqual([4, 4, 2, 13]);
    expect(counts('en')).toEqual(counts('de'));
  });

  it('E03-REQ-15: the home page links the enterprise architecture card with «Zur Seite →» / «Visit page →»', () => {
    for (const lang of langs) {
      const html = readFileSync(join(dist, lang, 'index.html'), 'utf8');
      const card = /<a\b[^>]*data-area-card="enterprise-architektur"[^>]*>([\s\S]*?)<\/a>/.exec(html);
      expect(card, lang).not.toBeNull();
      expect(card![0]).toContain(`href="${consultingPath(lang)}"`);
      expect(card![1]).toContain(lang === 'de' ? 'Zur Seite →' : 'Visit page →');
      // E04-REQ-35 (Story 2.3): the shop card is a link as well.
      expect(html).toMatch(/<a\b[^>]*data-area-card="3d-druckteile"/);
    }
  });
});
