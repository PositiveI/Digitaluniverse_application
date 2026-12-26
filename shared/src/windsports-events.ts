// Raw data of the Windsports app in DynamoDB (E06, AD-42): one item per call of the app in the table
// windsports-events, key `id`. Shared by the ingest Lambda and the import script (Story 6.1), the
// usage-figures job (6.2) and the admin read function (6.3), so all of them use the same names.
// Field values are personal data of foreign users (watch ID, coordinates): never log or print them.
//
// Two forms of a missing value live in the table: items written by windsports-ingest store "" for a
// field the app did not send; items imported from daten.csv keep the literal "undefined" that the old
// Lambda windsports-data wrote into the CSV. Consumers (6.2 job, 6.3 admin) must treat "" and "undefined"
// alike as missing wherever a rule depends on a value being present. Note for E06-REQ-32: the CSV job of
// today counts "undefined" as a value, so the comparison on the switch day has to apply the same rule to both.

/** Table of the raw data, owned by the stack windsports-backend (not a du- stack, AD-11). */
export const WINDSPORTS_EVENTS_TABLE = 'windsports-events';

/** The ten fields of the app payload, in the column order of daten.csv. Stored under these names. */
export const WINDSPORTS_EVENT_FIELDS = [
  'id',
  'watch_id',
  'watch',
  'app_name',
  'app_version',
  'ActivityStart',
  'activity',
  'Logo',
  'latitude',
  'longitude',
] as const;

export type WindsportsEventField = (typeof WINDSPORTS_EVENT_FIELDS)[number];

/** One item of windsports-events: every field as a string ("" when the app sent none). */
export type WindsportsEvent = Record<WindsportsEventField, string>;

/** Header line of the live daten.csv (read 2026-12-26), written when the file is created anew. */
export const WINDSPORTS_CSV_HEADER =
  'Id,Watch Id, Watch Model, Application Name, Application Version, Timestamp, Activity, Logo, Latitude, Longitude';

/** Normalised CSV column name (no BOM, no case, no spaces, dashes or underscores) → payload field. */
const COLUMN_FIELDS: Record<string, WindsportsEventField> = {
  id: 'id',
  watchid: 'watch_id',
  watch: 'watch',
  watchmodel: 'watch',
  appname: 'app_name',
  applicationname: 'app_name',
  appversion: 'app_version',
  applicationversion: 'app_version',
  activitystart: 'ActivityStart',
  timestamp: 'ActivityStart',
  activity: 'activity',
  logo: 'Logo',
  latitude: 'latitude',
  longitude: 'longitude',
};

/**
 * Payload field of a CSV column: the field of the same name, or the live header's name for it
 * ("Watch Id", " Watch Model", " Timestamp", …). Undefined for an unknown column.
 */
export function columnToField(column: string): WindsportsEventField | undefined {
  const key = column.replace(/^﻿/, '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  return Object.hasOwn(COLUMN_FIELDS, key) ? COLUMN_FIELDS[key] : undefined;
}

/** Text of a payload value as stored: null or missing → "", object → JSON, everything else String(v). */
export function fieldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * REST API windsports-statistics (created in the console, not in CDK): the app posts to
 * POST /statistic on the stage windsports, behind the Lambda authorizer basic_auth.
 * Only the integration of this method is switched (switch-api script); nothing else is changed.
 */
export const WINDSPORTS_API = {
  region: 'eu-central-1',
  restApiId: 'togqfji5fj',
  stage: 'windsports',
  resourcePath: '/statistic',
  httpMethod: 'POST',
} as const;

/** Lambda that writes the table (Story 6.1). */
export const WINDSPORTS_INGEST_FUNCTION = 'windsports-ingest';
/** The app's old Lambda that rewrites daten.csv; the way back until Story 6.4. */
export const WINDSPORTS_DATA_FUNCTION = 'windsports-data';
