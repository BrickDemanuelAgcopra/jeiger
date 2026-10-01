import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  ORGANIZATION_IMPORT_MAX_CHARS,
  canTransitionOrganization,
  importSectionsOf,
  parseCsv,
  parseHoursCell,
  parseOrganizationImport,
  toCsv,
} from '../src/index.js';

const BUSINESS = '0b0b0b0b-0000-4000-8000-000000000001';

describe('parseCsv (P101a)', () => {
  it('is the inverse of toCsv for cells toCsv leaves as they are', () => {
    // `csvCell` prefixes a formula-looking cell with `'`; every other cell
    // round-trips, quotes, commas and line ends included.
    const cell = fc.string().filter((text) => !/^[=+\-@\t\r]/u.test(text));
    fc.assert(
      fc.property(
        fc.array(cell, { minLength: 1, maxLength: 5 }),
        fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { maxLength: 6 }),
        (header, body) => {
          const rows = body.map((row) => header.map((_, index) => row[index] ?? ''));
          const parsed = parseCsv(toCsv(header, rows));
          expect(parsed.ok).toBe(true);
          if (!parsed.ok) return;
          // A record of one empty cell is an empty line and is dropped.
          const expected = [header, ...rows].filter(
            (record) => !(record.length === 1 && record[0] === ''),
          );
          expect(parsed.records).toEqual(expected);
        },
      ),
    );
  });

  it('takes a BOM, LF line ends, a missing final line end and unquoted cells', () => {
    expect(parseCsv('﻿a,b\n1,"x, ""y"""\n\n2,3')).toEqual({
      ok: true,
      records: [
        ['a', 'b'],
        ['1', 'x, "y"'],
        ['2', '3'],
      ],
    });
  });

  it('refuses what it would have to guess at', () => {
    expect(parseCsv('a,"b').ok).toBe(false);
    expect(parseCsv('a,"b"c').ok).toBe(false);
    expect(parseCsv('a,b"c"').ok).toBe(false);
  });
});

describe('parseHoursCell (P101a)', () => {
  it('reads a week, names each day once, and leaves the rest closed', () => {
    expect(parseHoursCell('mon=09:00-17:00,18:00-22:00; sun=closed')).toEqual({
      ok: true,
      hours: {
        '1': [
          { opens: '09:00', closes: '17:00' },
          { opens: '18:00', closes: '22:00' },
        ],
        '0': [],
      },
    });
  });

  it('refuses an unknown day, a repeated day, a bad interval and an overlap', () => {
    expect(parseHoursCell('mo=09:00-17:00').ok).toBe(false);
    expect(parseHoursCell('mon=09:00-17:00;mon=closed').ok).toBe(false);
    expect(parseHoursCell('mon=9-5').ok).toBe(false);
    expect(parseHoursCell('mon=25:00-26:00').ok).toBe(false);
    expect(parseHoursCell('mon=09:00-17:00,16:00-18:00').ok).toBe(false);
  });
});

describe('parseOrganizationImport (P101a — the dry run that needs no database)', () => {
  const header =
    'location,description,phone,website,email,hours,special_hours_date,special_hours,highlights,cta_action,cta_label';

  it('turns each good row into the changes the listing services take', () => {
    const csv = [
      header,
      'NYC-01,Fresh bread,+14155550123,https://example.com,hi@example.com,mon=08:00-16:00,2026-12-25,closed,wifi|patio|wifi,book,Book a table',
      `${BUSINESS},,,,,,,,patio,,`,
    ].join('\r\n');
    const parsed = parseOrganizationImport(csv, 10);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rows).toEqual([
      {
        record: 2,
        location: 'NYC-01',
        changes: {
          profile: {
            description: 'Fresh bread',
            phone: '+14155550123',
            website: 'https://example.com',
            email: 'hi@example.com',
          },
          hours: { '1': [{ opens: '08:00', closes: '16:00' }] },
          specialHours: { date: '2026-12-25', closed: true, intervals: [] },
          highlights: ['wifi', 'patio'],
          cta: { action: 'book', label: 'Book a table' },
        },
      },
      { record: 3, location: BUSINESS, changes: { highlights: ['patio'] } },
    ]);
    expect(importSectionsOf(parsed.rows[0]!.changes)).toEqual([
      'profile',
      'hours',
      'special_hours',
      'highlights',
      'cta',
    ]);
  });

  it('names every bad cell by record and column, and keeps the good rows', () => {
    const csv = [
      'location,phone,special_hours_date,special_hours,cta_action,cta_label,hours',
      'A1,0123,,,,,',
      'A2,,2026-13-01,10:00-14:00,,,',
      'A3,,,closed,share,Share,',
      'A4,,,,,,',
      '!bad,,,,,,mon=closed',
      'A5,+14155550123,,,,,',
      'A5,,,,,,tue=closed',
    ].join('\n');
    const parsed = parseOrganizationImport(csv, 100);
    expect(parsed.rows.map((row) => row.record)).toEqual([7]);
    expect(
      parsed.problems.map((problem) => [problem.record, problem.column, problem.code]),
    ).toEqual([
      [2, 'phone', 'invalid'],
      [3, 'special_hours_date', 'invalid'],
      [4, 'special_hours_date', 'pair'],
      [4, 'cta_action', 'invalid'],
      [5, 'location', 'no_changes'],
      [6, 'location', 'invalid'],
      [8, 'location', 'duplicate_location'],
    ]);
  });

  it('refuses a file whose header it cannot read, whole', () => {
    expect(parseOrganizationImport('location,photos\nA1,x', 10).problems).toEqual([
      expect.objectContaining({ record: 1, column: 'photos', code: 'unknown_column' }),
    ]);
    expect(parseOrganizationImport('hours\nmon=closed', 10).problems[0]?.code).toBe(
      'missing_column',
    );
    expect(parseOrganizationImport('location,location\nA,B', 10).problems[0]?.code).toBe(
      'duplicate_column',
    );
    expect(parseOrganizationImport('location', 10).problems[0]?.code).toBe('empty');
    expect(parseOrganizationImport('location,hours\nA,"x', 10).problems[0]?.code).toBe('malformed');
    expect(parseOrganizationImport('location,hours\nA,mon=closed', 10).problems).toEqual([]);
    expect(parseOrganizationImport('location,hours\nA,mon=closed', 10).rows).toHaveLength(1);
    expect(
      parseOrganizationImport('location,hours\nA,mon=closed\nB,tue=closed', 1).problems[0]?.code,
    ).toBe('too_many_rows');
    expect(
      parseOrganizationImport('location\n' + 'x'.repeat(ORGANIZATION_IMPORT_MAX_CHARS), 10)
        .problems[0]?.code,
    ).toBe('too_large');
    expect(
      parseOrganizationImport('location,hours\nA,mon=closed,extra', 10).problems[0]?.code,
    ).toBe('cell_count');
  });

  it('never passes a row it also refused (property)', () => {
    const cells = fc.constantFrom(
      '',
      'A1',
      'A2',
      'mon=closed',
      'x',
      '+14155550123',
      'patio',
      'book',
    );
    fc.assert(
      fc.property(
        fc.array(fc.tuple(cells, cells, cells, cells), { minLength: 1, maxLength: 20 }),
        (rows) => {
          const csv = ['location,hours,phone,highlights', ...rows.map((row) => row.join(','))].join(
            '\n',
          );
          const parsed = parseOrganizationImport(csv, 100);
          const refused = new Set(parsed.problems.map((problem) => problem.record));
          for (const row of parsed.rows) expect(refused.has(row.record)).toBe(false);
          // Every data record is either passed or refused.
          expect(parsed.rows.length + refused.size).toBe(rows.length);
        },
      ),
    );
  });
});

describe('organization statuses', () => {
  it('reinstates a suspension and never reopens a closed organization', () => {
    expect(canTransitionOrganization('active', 'suspended')).toBe(true);
    expect(canTransitionOrganization('suspended', 'active')).toBe(true);
    expect(canTransitionOrganization('closed', 'active')).toBe(false);
  });
});
