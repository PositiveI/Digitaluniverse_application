// Build switches of the site, one place for the default and the switch.
// DU_EA shows or hides the consulting microsite Enterprise Architektur (E03): with `off` its pages are
// not built and no page refers to it (home card, home intro, privacy). The workflows set DU_EA from the
// GitHub repository variables DU_EA_TEST (deploy-test.yml) and DU_EA_PROD (deploy-prod.yml).

/** Default of the microsite Enterprise Architektur when DU_EA is unset or empty: shown. */
export const EA_DEFAULT = true;

/**
 * Files in dist/_astro that only the microsite Enterprise Architektur uses: its stylesheet (named after the
 * route [consulting]) and the portrait stand-in, which is marked PLATZHALTER. Astro emits them even when
 * no EA page is built, so with DU_EA=off the build removes them (astro.config.mjs); otherwise the stand-in
 * would block the release (check:release).
 */
export const EA_ASSET_PREFIXES = ['_consulting_.', 'portrait-placeholder.'] as const;

/**
 * True when the microsite Enterprise Architektur is built. Read at call time so tests can set it.
 * Fail-closed: DU_EA is trimmed and lower-cased; allowed are on, off and empty (= EA_DEFAULT),
 * any other value (e.g. 'aus', 'true') throws and fails the build.
 */
export function eaEnabled(): boolean {
  const value = (process.env.DU_EA ?? '').trim().toLowerCase();
  if (value === '') return EA_DEFAULT;
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw new Error(
    `DU_EA="${process.env.DU_EA}" is unknown: use on or off, or leave it empty (default: ${EA_DEFAULT ? 'on' : 'off'}).`,
  );
}
