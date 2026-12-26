// E06-REQ-07/08: the row appended to daten.csv while the CSV is still written.
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { aggregate } from '../../stats/src/aggregate.ts';
import { parse } from 'csv-parse/sync';
import { WINDSPORTS_CSV_HEADER, type WindsportsEvent } from '../../shared/src/windsports-events.ts';
import { appendCsvRow, appendRow, CSV_MAX_ATTEMPTS, CsvAppendError, csvCell, csvRow } from '../src/csv-append.ts';
import { awsError, fakeS3 } from './helpers.ts';

const EVENT: WindsportsEvent = {
  id: 'fx-sess-1',
  watch_id: 'fx-watch-1',
  watch: '006-B3290-00',
  app_name: 'Windsports',
  app_version: '4.2.0',
  ActivityStart: '26.12.2026  14:05',
  activity: 'windsurfing',
  Logo: '',
  latitude: '46.1',
  longitude: '9.2',
};
const TARGET = { bucket: 'fx-bucket', key: 'daten.csv' };

describe('csvRow', () => {
  it('follows the column order of the live header', () => {
    expect(csvRow(WINDSPORTS_CSV_HEADER, EVENT)).toBe('fx-sess-1,fx-watch-1,006-B3290-00,Windsports,4.2.0,26.12.2026  14:05,windsurfing,,46.1,9.2');
  });

  it('follows any other header order; unknown columns stay empty', () => {
    expect(csvRow('\uFEFFlatitude,id,unknown, Watch Id', EVENT)).toBe('46.1,fx-sess-1,,fx-watch-1');
  });

  it('quotes values with comma, quote or line break (RFC 4180) so csv-parse reads them back', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell('plain')).toBe('plain');
    const row = csvRow(WINDSPORTS_CSV_HEADER, { ...EVENT, activity: 'wind, "kite"\nfoil' });
    const [parsed] = parse(`${row}\n`) as string[][];
    expect(parsed[6]).toBe('wind, "kite"\nfoil');
  });
});

describe('appendRow', () => {
  it('existing file: content.trim() + newline + row + newline, as windsports-data wrote it', () => {
    expect(appendRow(`${WINDSPORTS_CSV_HEADER}\nold\n\n`, EVENT)).toBe(`${WINDSPORTS_CSV_HEADER}\nold\n${csvRow(WINDSPORTS_CSV_HEADER, EVENT)}\n`);
  });

  it('new or empty file: the live header, then the row', () => {
    for (const content of [undefined, '', '  \n']) {
      expect(appendRow(content, EVENT)).toBe(`${WINDSPORTS_CSV_HEADER}\n${csvRow(WINDSPORTS_CSV_HEADER, EVENT)}\n`);
    }
  });
});

describe('appendCsvRow', () => {
  it('missing file: written with If-None-Match: *', async () => {
    const s3 = fakeS3();
    expect(await appendCsvRow(s3 as never, TARGET, EVENT)).toEqual({ attempts: 1 });
    expect(s3.calls[1].input).toMatchObject({ IfNoneMatch: '*', ContentType: 'text/csv' });
    expect(s3.object!.content).toBe(`${WINDSPORTS_CSV_HEADER}\n${csvRow(WINDSPORTS_CSV_HEADER, EVENT)}\n`);
  });

  it('lost race (412): reads again and appends to the newer file, nothing is overwritten', async () => {
    const s3 = fakeS3({ content: `${WINDSPORTS_CSV_HEADER}\nrow-a\n` });
    const send = s3.send.bind(s3);
    let raced = false;
    const racing = {
      async send(command: { constructor: { name: string }; input: Record<string, unknown> }): Promise<unknown> {
        // Another call writes between our GetObject and PutObject (once).
        if (command.constructor.name === 'PutObjectCommand' && !raced) {
          raced = true;
          s3.replace(`${WINDSPORTS_CSV_HEADER}\nrow-a\nrow-b\n`);
        }
        return send(command);
      },
    };
    expect(await appendCsvRow(racing as never, TARGET, EVENT)).toEqual({ attempts: 2 });
    expect(s3.object!.content).toBe(`${WINDSPORTS_CSV_HEADER}\nrow-a\nrow-b\n${csvRow(WINDSPORTS_CSV_HEADER, EVENT)}\n`);
  });

  it(`gives up after ${CSV_MAX_ATTEMPTS} conflicts (412/409)`, async () => {
    const s3 = fakeS3({ content: WINDSPORTS_CSV_HEADER, putErrors: [awsError('PreconditionFailed', 412), awsError('ConditionalRequestConflict', 409), awsError('PreconditionFailed', 412)] });
    await expect(appendCsvRow(s3 as never, TARGET, EVENT)).rejects.toEqual(new CsvAppendError('WRITE_CONFLICT'));
    expect(s3.calls.filter((c) => c.constructor.name === 'PutObjectCommand')).toHaveLength(CSV_MAX_ATTEMPTS);
  });

  it('other errors end at once with a code that holds only the error name', async () => {
    const s3 = fakeS3({ content: WINDSPORTS_CSV_HEADER, putErrors: [awsError('AccessDenied', 403)] });
    const error = (await appendCsvRow(s3 as never, TARGET, EVENT).catch((e: unknown) => e)) as CsvAppendError;
    expect(error).toBeInstanceOf(CsvAppendError);
    expect(error.message).toBe('csv append failed: WRITE_AccessDenied');
    expect(s3.calls).toHaveLength(2);
  });

  it('a response with ETag but no readable body: READ_WITHOUT_BODY, no PutObject (file not replaced)', async () => {
    const calls: string[] = [];
    const s3 = {
      async send(command: { constructor: { name: string } }): Promise<unknown> {
        calls.push(command.constructor.name);
        return { ETag: '"etag-0"' };
      },
    };
    await expect(appendCsvRow(s3 as never, TARGET, EVENT)).rejects.toEqual(new CsvAppendError('READ_WITHOUT_BODY'));
    expect(calls).toEqual(['GetObjectCommand']);
  });
});

describe('rows of windsports-ingest stay readable for the usage-figures job until 6.2', () => {
  it('aggregate counts sessions and watches of appended rows (empty cells, quoted cells, noid- ids)', async () => {
    const legacy = `${WINDSPORTS_CSV_HEADER}\nfx-old-1,fx-watch-0,006-B1,Windsports,4.0.0,1.1.2026  10:00,windsurfing,,47.1,8.2\n`;
    const events: WindsportsEvent[] = [
      { ...EVENT, id: 'fx-sess-1', watch_id: 'fx-watch-1', activity: 'wind, "kite"' },
      { ...EVENT, id: 'fx-sess-2', watch_id: 'fx-watch-2', Logo: '', latitude: '' },
      { ...EVENT, id: 'noid-fx-request-3', watch_id: 'fx-watch-3' },
      { ...EVENT, id: 'fx-sess-4', watch_id: '' },
      { ...EVENT, id: 'fx-sess-5', watch_id: 'fx-watch-1' },
    ];
    const content = events.reduce<string>((csv, event) => appendRow(csv, event), legacy);
    const stats = await aggregate(Readable.from([Buffer.from(content, 'utf8')]), {
      minWatchesPerCountry: 10,
      now: new Date('2026-12-26T12:00:00Z'),
    });
    // Sessions: legacy + 1, 2, noid-3, 5 (4 has no watch_id); watches: 0, 1, 2, 3.
    expect(stats.sessions).toBe(5);
    expect(stats.watches).toBe(4);
  });
});
