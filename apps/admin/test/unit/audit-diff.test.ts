/**
 * The audit viewer's diff (`CFG-2`).
 *
 * The failure worth guarding against is not a missing row — it is a row that
 * reads as "nothing changed" when something did, or as a change when nothing
 * did. Both would make the audit log actively misleading on the one screen
 * whose whole purpose is to be trustworthy.
 */

import { describe, expect, it } from 'vitest';

import { auditDiff, formatAuditValue, valuesEqual } from '../../src/lib/audit-diff';

describe('auditDiff', () => {
  it('shows a scalar change as one row with no field name', () => {
    // A config row's diff. `before: null` on the first write is the common case.
    expect(auditDiff(null, 5)).toEqual([{ path: '', before: null, after: 5, change: 'changed' }]);
    expect(auditDiff(3, 5)).toEqual([{ path: '', before: 3, after: 5, change: 'changed' }]);
  });

  it('walks the keys of two objects, in before-then-after order', () => {
    const rows = auditDiff(
      { state: 'disabled', rolloutPct: 0 },
      { state: 'rollout', rolloutPct: 10, targeting: { countries: ['GB'] } },
    );

    expect(rows.map((row) => row.path)).toEqual(['state', 'rolloutPct', 'targeting']);
    expect(rows.map((row) => row.change)).toEqual(['changed', 'changed', 'added']);
  });

  it('marks a key only the before side had as removed', () => {
    const rows = auditDiff({ a: 1, b: 2 }, { a: 1 });
    expect(rows.find((row) => row.path === 'b')?.change).toBe('removed');
  });

  it('keeps unchanged keys, dimmed rather than dropped', () => {
    // An auditor's next question after "what changed" is usually "and what was
    // everything else at the time".
    const rows = auditDiff(
      { state: 'enabled', targeting: {} },
      { state: 'enabled', targeting: { countries: ['GB'] } },
    );

    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.path === 'state')?.change).toBe('unchanged');
  });

  it('compares arrays and nested objects by value, not by reference', () => {
    // The row this exists to prevent: a value that made a round trip through a
    // serialiser and came back key-reordered must not read as a change.
    const rows = auditDiff(
      { targeting: { countries: ['GB', 'US'], platforms: ['web'] } },
      { targeting: { platforms: ['web'], countries: ['GB', 'US'] } },
    );

    expect(rows[0]?.change).toBe('unchanged');
  });

  it('treats an array as a whole value rather than walking it', () => {
    const rows = auditDiff(['a'], ['a', 'b']);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.path).toBe('');
    expect(rows[0]?.change).toBe('changed');
  });

  it('reports a creation and a deletion of a whole value', () => {
    expect(auditDiff(undefined, { a: 1 })[0]?.change).toBe('added');
    expect(auditDiff({ a: 1 }, undefined)[0]?.change).toBe('removed');
  });
});

describe('valuesEqual', () => {
  it('is deep and order-insensitive for object keys', () => {
    expect(valuesEqual({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 })).toBe(true);
    expect(valuesEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false);
  });

  it("is order-sensitive for arrays, because a list's order is data", () => {
    expect(valuesEqual(['a', 'b'], ['b', 'a'])).toBe(false);
  });

  it('distinguishes null, undefined and zero', () => {
    expect(valuesEqual(null, undefined)).toBe(false);
    expect(valuesEqual(0, false)).toBe(false);
    expect(valuesEqual('', null)).toBe(false);
  });
});

describe('formatAuditValue', () => {
  it('tells absent, null and empty apart', () => {
    // Three different facts about a config row, and a viewer that showed the
    // same dash for all three would be the reason somebody misreads the log.
    expect(formatAuditValue(undefined)).toBe('—');
    expect(formatAuditValue(null)).toBe('null');
    expect(formatAuditValue('')).toBe('(empty)');
  });

  it('renders a string as itself, without quotes', () => {
    expect(formatAuditValue('JEIGER is briefly unavailable.')).toBe(
      'JEIGER is briefly unavailable.',
    );
  });

  it('pretty-prints an object so a diff is readable', () => {
    expect(formatAuditValue({ countries: ['GB'] })).toBe('{\n  "countries": [\n    "GB"\n  ]\n}');
  });

  it('never throws on a value it cannot serialise', () => {
    // A circular value cannot come out of `jsonb`, but a viewer that threw on
    // one row would hide every row after it.
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(formatAuditValue(circular)).toBe('(unrenderable)');
  });
});
