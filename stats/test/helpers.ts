// Test helpers: fixture files with invented IDs and coordinates (never real data), the values of
// the personal columns of a fixture, and a CSV builder for generated cases.
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';

export const fixturePath = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
export const fixture = (name: string) => readFileSync(fixturePath(name));

/** Body as the S3 client delivers it: a stream of byte chunks (here split in small pieces). */
export function body(content: string | Buffer, chunkSize = 37): Readable {
  const bytes = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const parts: Buffer[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) parts.push(bytes.subarray(i, i + chunkSize));
  return Readable.from(parts);
}

/**
 * Values of id, watch_id, latitude and longitude in a fixture (personal data in real files):
 * none of them may appear in the written file, the logs or an error message. Very short values
 * (such as 0) are left out, they would match anywhere.
 */
export function personalValues(name: string): string[] {
  const rows: string[][] = parse(fixture(name), { bom: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true, delimiter: name.includes('semicolon') ? ';' : ',' });
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const columns = ['id', 'watch_id', 'latitude', 'longitude'].map((c) => header.indexOf(c)).filter((i) => i >= 0);
  const values = rows.slice(1).flatMap((row) => columns.map((i) => (row[i] ?? '').trim()));
  return [...new Set(values.filter((v) => v.length >= 4))];
}

export interface Row {
  id: string;
  watch_id: string;
  latitude?: string;
  longitude?: string;
  ActivityStart?: string;
  app_name?: string;
}

/** CSV with the columns of the app payload. */
export function csv(rows: Row[], delimiter = ','): string {
  const columns = ['id', 'watch_id', 'latitude', 'longitude', 'ActivityStart', 'app_name'] as const;
  return [columns.join(delimiter), ...rows.map((r) => columns.map((c) => r[c] ?? '').join(delimiter))].join('\n') + '\n';
}

/** Invented session points at known spots (E02-REQ-32). */
export const SPOTS = {
  silvaplana: { latitude: '46.4552', longitude: '9.7951', code: 'CH' },
  tarifa: { latitude: '36.0702', longitude: '-5.6913', code: 'ES' },
  sylt: { latitude: '54.9011', longitude: '8.3077', code: 'DE' },
  gardasee: { latitude: '45.6531', longitude: '10.7069', code: 'IT' },
  maui: { latitude: '20.9364', longitude: '-156.4317', code: 'US' },
} as const;

/** n sessions of n different watches at one spot. */
export function watchesAt(spot: keyof typeof SPOTS, n: number, prefix = spot): Row[] {
  const { latitude, longitude } = SPOTS[spot];
  return Array.from({ length: n }, (_, i) => ({
    id: `fx-${prefix}-s${i}`,
    watch_id: `fx-${prefix}-w${i}`,
    latitude,
    longitude,
    ActivityStart: '1.6.2026  10:00',
    app_name: 'Windsports',
  }));
}
