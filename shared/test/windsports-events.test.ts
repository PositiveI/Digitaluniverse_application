// E06-REQ-02, E06-REQ-17: names of the raw-data table shared by ingest, import, job (6.2) and admin (6.3).
import { describe, expect, it } from 'vitest';
import {
  columnToField,
  fieldText,
  WINDSPORTS_CSV_HEADER,
  WINDSPORTS_EVENT_FIELDS,
  WINDSPORTS_EVENTS_TABLE,
} from '../src/windsports-events.ts';

describe('windsports-events', () => {
  it('table name and the ten payload fields in CSV order', () => {
    expect(WINDSPORTS_EVENTS_TABLE).toBe('windsports-events');
    expect(WINDSPORTS_EVENT_FIELDS).toEqual(['id', 'watch_id', 'watch', 'app_name', 'app_version', 'ActivityStart', 'activity', 'Logo', 'latitude', 'longitude']);
  });

  it('every column of the live header maps to the field at the same position', () => {
    expect(WINDSPORTS_CSV_HEADER.split(',').map(columnToField)).toEqual([...WINDSPORTS_EVENT_FIELDS]);
  });

  it('payload names map to themselves; BOM, case and spaces do not matter; unknown is undefined', () => {
    for (const field of WINDSPORTS_EVENT_FIELDS) expect(columnToField(field)).toBe(field);
    expect(columnToField('\uFEFF ID ')).toBe('id');
    expect(columnToField('Activity-Start')).toBe('ActivityStart');
    expect(columnToField('Extra')).toBeUndefined();
    expect(columnToField('constructor')).toBeUndefined();
    expect(columnToField('__proto__')).toBeUndefined();
  });

  it('fieldText: null and missing → "", objects as JSON, everything else as String', () => {
    expect(fieldText(undefined)).toBe('');
    expect(fieldText(null)).toBe('');
    expect(fieldText(46.5)).toBe('46.5');
    expect(fieldText(0)).toBe('0');
    expect(fieldText(false)).toBe('false');
    expect(fieldText('x')).toBe('x');
    expect(fieldText({ a: 1 })).toBe('{"a":1}');
    expect(fieldText([1, 2])).toBe('[1,2]');
  });
});
