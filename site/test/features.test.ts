// E03-REQ-01/15, E01-REQ-13: the switch DU_EA of the microsite Enterprise Architektur (features.ts).
// Empty or unset = default (on), on/off trimmed and in any case, any other value fails the build.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EA_DEFAULT, eaEnabled } from '../src/features';

describe('eaEnabled (DU_EA)', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('E03-REQ-01: the default is on', () => {
    expect(EA_DEFAULT).toBe(true);
  });

  it('E03-REQ-01: unset -> default (on)', () => {
    vi.stubEnv('DU_EA', undefined);
    expect(eaEnabled()).toBe(EA_DEFAULT);
  });

  it.each(['', '   '])('E03-REQ-01: empty %j -> default (on)', (value) => {
    vi.stubEnv('DU_EA', value);
    expect(eaEnabled()).toBe(EA_DEFAULT);
  });

  it.each(['on', ' ON ', 'On'])('E03-REQ-01: %j -> on', (value) => {
    vi.stubEnv('DU_EA', value);
    expect(eaEnabled()).toBe(true);
  });

  it.each(['off', 'Off', ' OFF '])('E03-REQ-15: %j -> off', (value) => {
    vi.stubEnv('DU_EA', value);
    expect(eaEnabled()).toBe(false);
  });

  it.each(['aus', 'ein', 'true', 'false', '0', '1', 'o n'])(
    'E01-REQ-13: unknown %j fails with the value and the allowed values',
    (value) => {
      vi.stubEnv('DU_EA', value);
      expect(() => eaEnabled()).toThrow(`DU_EA="${value}" is unknown`);
      expect(() => eaEnabled()).toThrow(/use on or off, or leave it empty/);
    },
  );
});
