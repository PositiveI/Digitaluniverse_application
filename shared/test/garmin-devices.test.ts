// Garmin device names for the watch model: cleaning of store names, parsing of the store's device list,
// generated snapshot, lookup by part number.
import { describe, expect, it } from 'vitest';
import {
  cleanDeviceName,
  deviceDataSource,
  garminDeviceName,
  MAX_DEVICE_NAME_LENGTH,
  parseDeviceTypes,
  PART_NUMBER,
  watchModelLabel,
} from '../src/garmin-devices.ts';
import { GARMIN_DEVICE_NAMES, GARMIN_DEVICES_FETCHED_ON } from '../src/garmin-devices-data.ts';

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: String(i), partNumber: `006-B${String(1000 + i)}-00`, name: `Gerät ${i}` }));

describe('cleanDeviceName', () => {
  it('drops ® and ™, collapses spaces, keeps diacritics', () => {
    expect(cleanDeviceName('fēnix® 8 AMOLED (47mm/51mm)')).toBe('fēnix 8 AMOLED (47mm/51mm)');
    expect(cleanDeviceName('  Instinct® 2 - dēzl™  Edition ')).toBe('Instinct 2 - dēzl Edition');
  });

  it('rejects non-strings, control characters and angle brackets; cuts long names', () => {
    expect(cleanDeviceName(42)).toBe('');
    expect(cleanDeviceName('a\u0007b')).toBe('');
    expect(cleanDeviceName('<script>')).toBe('');
    expect(Array.from(cleanDeviceName('x'.repeat(100)))).toHaveLength(MAX_DEVICE_NAME_LENGTH);
  });
});

describe('parseDeviceTypes', () => {
  it('keeps valid entries sorted by part number, skips invalid ones', () => {
    const list = [
      { partNumber: '006-B4631-00', name: 'fēnix® 8 Pro' },
      { partNumber: '006-B2431-00', name: 'Forerunner® 235' },
      { partNumber: 'bogus', name: 'X' },
      { partNumber: '006-B9999-00', name: '' },
      null,
      { partNumber: '006-B2431-00', name: 'Forerunner® 235' },
    ];
    expect(parseDeviceTypes(list, 2)).toEqual([
      ['006-B2431-00', 'Forerunner 235'],
      ['006-B4631-00', 'fēnix 8 Pro'],
    ]);
  });

  it('throws on a non-list, a short list and two names for one part number', () => {
    expect(() => parseDeviceTypes({ devices: [] })).toThrow('DEVICE_LIST_NOT_ARRAY');
    expect(() => parseDeviceTypes(many(99))).toThrow('DEVICE_LIST_TOO_SHORT(99)');
    expect(parseDeviceTypes(many(100))).toHaveLength(100);
    expect(() =>
      parseDeviceTypes([...many(100), { partNumber: '006-B1000-00', name: 'anders' }]),
    ).toThrow('DEVICE_NAME_CONFLICT(006-B1000-00)');
  });

  it('deviceDataSource writes a module with the entries', () => {
    const source = deviceDataSource([['006-B2431-00', 'Forerunner "235"']], '2026-12-26');
    expect(source).toContain('export const GARMIN_DEVICES_FETCHED_ON = "2026-12-26";');
    expect(source).toContain('["006-B2431-00", "Forerunner \\"235\\""],');
    expect(source).toContain('1 devices');
  });
});

describe('snapshot and lookup', () => {
  it('the committed snapshot is valid, sorted and unique', () => {
    expect(GARMIN_DEVICES_FETCHED_ON).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(GARMIN_DEVICE_NAMES.length).toBeGreaterThanOrEqual(100);
    const parts = GARMIN_DEVICE_NAMES.map(([part]) => part);
    expect(parts.every((p) => PART_NUMBER.test(p))).toBe(true);
    expect([...parts].sort()).toEqual(parts);
    expect(new Set(parts).size).toBe(parts.length);
    expect(GARMIN_DEVICE_NAMES.every(([, name]) => name !== '' && cleanDeviceName(name) === name)).toBe(true);
  });

  it('maps known part numbers to device names, unknown to the raw value', () => {
    expect(garminDeviceName('006-B4631-00')).toBe('fēnix 8 Pro');
    expect(garminDeviceName(' 006-b3290-00 ')).toBe('fēnix 6 Pro');
    expect(garminDeviceName('006-B0000-00')).toBeUndefined();
    expect(garminDeviceName(undefined)).toBeUndefined();
    expect(watchModelLabel('006-B4315-00')).toBe('Forerunner 965');
    expect(watchModelLabel('fenix7')).toBe('fenix7');
  });
});
