// E06-REQ-17 to E06-REQ-20: import of daten.csv into windsports-events (fixture with the live header,
// a repeated id and empty ids; fake DynamoDB and S3).
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WINDSPORTS_RAW } from '../../infra/lib/windsports-raw.ts';
import { WINDSPORTS_CSV_HEADER } from '../../shared/src/windsports-events.ts';
import { CONCURRENCY, parseOptions, planImport, run, writeItems } from '../scripts/import-csv.ts';
import { awsError, fakeDynamo, fakeS3, fixturePath, fixtureText } from './helpers.ts';

/** Field values of the fixture that must never be printed. */
const SECRETS = ['fx-sess-000', 'fx-watch-', '46.4552', '9.7951', '36.0702', '-5.6913', '-156.4317'];

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) } };
}

function expectNoSecrets(lines: string[]) {
  for (const secret of SECRETS) expect(lines.join('\n'), secret).not.toContain(secret);
}

describe('planImport', () => {
  it('maps every column of the live header to its payload field; first row per id; empty ids skipped', () => {
    const plan = planImport(fixtureText('daten.csv'));
    expect(plan.read).toBe(8);
    expect(plan.skippedDuplicate).toBe(1);
    expect(plan.skippedEmpty).toBe(2);
    expect(plan.items.map((i) => i.id)).toEqual(['fx-sess-0001', 'fx-sess-0002', 'fx-sess-0003', 'fx-sess-0004', 'fx-sess-0005']);
    expect(plan.items[0]).toEqual({
      id: 'fx-sess-0001',
      watch_id: 'fx-watch-aaa1',
      watch: 'fx-model-006-B3290',
      app_name: 'Windsports',
      app_version: '4.2.0',
      ActivityStart: '3.7.2026  14:05',
      activity: 'windsurfing',
      Logo: '',
      latitude: '46.4552',
      longitude: '9.7951',
    });
    expect(plan.items[2].latitude).toBe('');
    // The last fixture row has 11 cells (unquoted comma): counted, imported as it is.
    expect(plan.columnMismatch).toBe(1);
  });

  it('payload names as header work too; missing columns become ""', () => {
    const plan = planImport('id,watch_id,latitude\nfx-a,fx-w,1.5\n');
    expect(plan.items[0]).toMatchObject({ id: 'fx-a', watch_id: 'fx-w', latitude: '1.5', longitude: '', Logo: '' });
  });

  it.each([
    ['unknown column', `${WINDSPORTS_CSV_HEADER}, Extra\n`, 'unbekannte Spalte 11'],
    ['no id column', 'watch_id,latitude\nfx-w,1\n', 'ohne Spalte id'],
    ['a field twice', 'id,Watch Id,watch_id\n', 'watch_id doppelt'],
    ['empty file', '', 'ohne Kopfzeile'],
  ])('%s: format error', (_label, text, message) => {
    expect(() => planImport(text)).toThrow(message);
  });
});

describe('run', () => {
  it('first run: written = unique ids, skipped = duplicates + empty; report only numbers', async () => {
    const dynamo = fakeDynamo();
    const { out, err, io: output } = io();
    const code = await run(['--file', fixturePath('daten.csv')], output, () => ({ s3: fakeS3() as never, dynamo: dynamo as never }));
    expect(code).toBe(0);
    expect(dynamo.items.size).toBe(5);
    for (const call of dynamo.calls) expect(call.input).toMatchObject({ TableName: 'windsports-events', ConditionExpression: 'attribute_not_exists(id)' });
    expect(out).toEqual([
      'gelesen:      8',
      'übersprungen: 3 (doppelte id: 1, leere id: 2)',
      'abweichende Spaltenzahl: 1 (trotzdem übernommen, Werte evtl. verschoben)',
      'geschrieben:  5',
      'vorhanden:    0 (unverändert)',
      'fehlgeschlagen: 0',
    ]);
    expect(err).toEqual([]);
    expectNoSecrets([...out, ...err]);
  });

  it('second run: written 0, existing = all; items unchanged (E06-REQ-18)', async () => {
    const dynamo = fakeDynamo();
    const make = () => ({ s3: fakeS3() as never, dynamo: dynamo as never });
    await run(['--file', fixturePath('daten.csv')], io().io, make);
    const before = JSON.stringify([...dynamo.items]);
    const { out, io: output } = io();
    expect(await run(['--file', fixturePath('daten.csv')], output, make)).toBe(0);
    expect(out).toContain('geschrieben:  0');
    expect(out).toContain('vorhanden:    5 (unverändert)');
    expect(JSON.stringify([...dynamo.items])).toBe(before);
  });

  it('--dry-run writes nothing and reports what it would write', async () => {
    const dynamo = fakeDynamo();
    const { out, io: output } = io();
    expect(await run(['--file', fixturePath('daten.csv'), '--dry-run'], output, () => ({ s3: fakeS3() as never, dynamo: dynamo as never }))).toBe(0);
    expect(dynamo.calls).toHaveLength(0);
    expect(out).toContain('abweichende Spaltenzahl: 1 (trotzdem übernommen, Werte evtl. verschoben)');
    expect(out.at(-1)).toBe('zu schreiben: 5 (Trockenlauf, nichts geschrieben; Tabelle windsports-events)');
  });

  it('without --file it reads daten.csv of the app bucket with one GetObject', async () => {
    const s3 = fakeS3({ content: fixtureText('daten.csv') });
    const dynamo = fakeDynamo();
    const profiles: Array<string | undefined> = [];
    const code = await run(['--profile', 'fx-sso'], io().io, (profile) => {
      profiles.push(profile);
      return { s3: s3 as never, dynamo: dynamo as never };
    });
    expect(code).toBe(0);
    expect(profiles).toEqual(['fx-sso']);
    expect(s3.calls).toHaveLength(1);
    expect(s3.calls[0]).toBeInstanceOf(GetObjectCommand);
    expect(s3.calls[0].input).toEqual({ Bucket: WINDSPORTS_RAW.bucketName, Key: WINDSPORTS_RAW.key });
    expect(dynamo.items.size).toBe(5);
  });

  it('unknown column: exit 2 before anything is written', async () => {
    const dynamo = fakeDynamo();
    const { err, io: output } = io();
    const s3 = fakeS3({ content: `${WINDSPORTS_CSV_HEADER},Extra\nfx-sess-0001,fx-watch-aaa1,,,,,,,46.4552,9.7951,x\n` });
    expect(await run([], output, () => ({ s3: s3 as never, dynamo: dynamo as never }))).toBe(2);
    expect(dynamo.calls).toHaveLength(0);
    expect(err[0]).toMatch(/^Abbruch, nichts geschrieben: unbekannte Spalte 11/);
    expectNoSecrets(err);
  });

  it('read error: exit 1 with the error name only', async () => {
    const { err, io: output } = io();
    expect(await run([], output, () => ({ s3: fakeS3({ getError: awsError('AccessDenied', 403) }) as never, dynamo: fakeDynamo() as never }))).toBe(1);
    expect(err).toEqual(['Fehler beim Lesen der CSV: AccessDenied']);
  });

  it('failed writes: exit 1, counted, error names only', async () => {
    const dynamo = fakeDynamo({ error: (input) => ((input.Item as { id: { S: string } }).id.S === 'fx-sess-0002' ? awsError('ThrottlingException', 400) : undefined) });
    const { out, err, io: output } = io();
    expect(await run(['--file', fixturePath('daten.csv')], output, () => ({ s3: fakeS3() as never, dynamo: dynamo as never }))).toBe(1);
    expect(out).toContain('geschrieben:  4');
    expect(out).toContain('fehlgeschlagen: 1');
    expect(err[0]).toMatch(/^Fehler: ThrottlingException;/);
    expectNoSecrets([...out, ...err]);
  });

  it('usage errors: exit 2', async () => {
    for (const argv of [['--nope'], ['--table', ' '], ['positional'], ['--file', ''], ['--file', '  ']]) {
      const { err, io: output } = io();
      expect(await run(argv, output, () => ({ s3: fakeS3() as never, dynamo: fakeDynamo() as never }))).toBe(2);
      expect(err[0]).toContain('usage: npm run import-csv');
    }
  });
});

describe('writeItems', () => {
  it(`runs at most ${CONCURRENCY} PutItem calls at a time`, async () => {
    let active = 0;
    let peak = 0;
    const dynamo = {
      async send() {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 1));
        active -= 1;
        return {};
      },
    };
    const items = Array.from({ length: 50 }, (_, i) => ({ ...planImport('id\nx\n').items[0], id: `fx-${i}` }));
    const result = await writeItems(dynamo, 'windsports-events', items);
    expect(result.written).toBe(50);
    expect(peak).toBe(CONCURRENCY);
  });
});

describe('blank --file', () => {
  it('is a usage error and never falls back to the S3 object', async () => {
    const s3 = fakeS3({ content: fixtureText('daten.csv') });
    const { err, io: output } = io();
    expect(await run(['--file', ' '], output, () => ({ s3: s3 as never, dynamo: fakeDynamo() as never }))).toBe(2);
    expect(err[0]).toMatch(/^--file is empty/);
    expect(s3.calls).toHaveLength(0);
  });
});

describe('--file path', () => {
  it('a relative --file resolves against INIT_CWD (where npm was started, not windsports/), an absolute one stays', () => {
    const saved = process.env.INIT_CWD;
    const operatorDir = join(tmpdir(), 'fx-operator');
    process.env.INIT_CWD = operatorDir;
    try {
      expect(parseOptions(['--file', 'daten.csv']).file).toBe(join(operatorDir, 'daten.csv'));
      expect(parseOptions(['--file', fixturePath('daten.csv')]).file).toBe(fixturePath('daten.csv'));
    } finally {
      if (saved === undefined) delete process.env.INIT_CWD;
      else process.env.INIT_CWD = saved;
    }
  });
});
