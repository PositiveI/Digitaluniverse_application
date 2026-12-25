// Operator data for the imprint and the privacy policy (E01-REQ-08), kept in one place.
// Fields the operator has not delivered yet contain PLATZHALTER. The release check
// (npm run check:release -w site) blocks the deploy to www while any PLATZHALTER is in the build.
import type { Lang } from './i18n';

export interface Operator {
  /** Responsible person (natural person or company). */
  readonly name: string;
  readonly street: string;
  /** Postal code and town, e.g. "8000 Zürich". */
  readonly postalCodeAndTown: string;
  readonly country: Record<Lang, string>;
  readonly email: string;
  /** Swiss company number (UID), only if registered. */
  readonly uid?: string;
}

export const operator: Operator = {
  name: 'PLATZHALTER Vorname Nachname',
  street: 'PLATZHALTER Strasse und Hausnummer',
  postalCodeAndTown: 'PLATZHALTER PLZ Ort',
  country: { de: 'Schweiz', en: 'Switzerland' },
  email: 'info@digitaluniverse.ch',
};
