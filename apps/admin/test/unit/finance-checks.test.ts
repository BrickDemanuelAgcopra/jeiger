/**
 * The finance reads that had no screen (TASK-340 · `MON-6`).
 */

import { describe, expect, it } from 'vitest';

import {
  FINANCE_CHECKS,
  FINANCE_CHECK_ROWS_MAX,
  financeCheckOf,
  financeCheckPath,
  financeTable,
  financeWindow,
} from '@/lib/finance-checks';

const NOW = new Date('2026-12-29T15:30:00Z');

describe('the checks', () => {
  it('are the eight finance routes that had no page, each chosen by its key', () => {
    expect(FINANCE_CHECKS.map((check) => check.path).toSorted()).toEqual([
      'failures',
      'fraud-alerts',
      'invoices',
      'payout-accounts',
      'payouts',
      'reconciliation',
      'tax',
      'webhooks',
    ]);
    expect(financeCheckOf('invoices')?.label).toBe('Invoices');
    expect(financeCheckOf('nope')).toBeNull();
    expect(financeCheckOf(['invoices'])).toBeNull();
    expect(financeCheckOf(undefined)).toBeNull();
  });

  it('state their window when the route asks for one: the last thirty days, through today', () => {
    expect(financeWindow(NOW)).toEqual({
      from: '2026-11-30T00:00:00.000Z',
      to: '2026-12-30T00:00:00.000Z',
    });
    const failures = FINANCE_CHECKS.find((check) => check.key === 'failures');
    const invoices = FINANCE_CHECKS.find((check) => check.key === 'invoices');
    if (failures === undefined || invoices === undefined) throw new Error('missing check');
    expect(financeCheckPath(failures, NOW)).toBe(
      '/admin/finance/failures?from=2026-11-30T00%3A00%3A00.000Z&to=2026-12-30T00%3A00%3A00.000Z',
    );
    expect(financeCheckPath(invoices, NOW)).toBe('/admin/finance/invoices');
  });
});

describe('an answer as a table', () => {
  it('is one row per item of a list, with every field any item has', () => {
    expect(
      financeTable({
        items: [
          { id: 'a', amount: 5, ok: true },
          { id: 'b', note: null, nested: { x: 1 } },
        ],
        total: 2,
      }),
    ).toEqual({
      columns: ['id', 'amount', 'ok', 'note', 'nested'],
      rows: [
        { id: 'a', amount: '5', ok: 'true', note: '—', nested: '—' },
        { id: 'b', amount: '—', ok: '—', note: '—', nested: '{"x":1}' },
      ],
      truncated: false,
    });
  });

  it('is one row per field of anything else, hiding nothing', () => {
    expect(financeTable({ failed: 3, byCode: { card_declined: 2 } })).toEqual({
      columns: ['field', 'value'],
      rows: [
        { field: 'failed', value: '3' },
        { field: 'byCode', value: '{"card_declined":2}' },
      ],
      truncated: false,
    });
    expect(financeTable(null).rows).toEqual([{ value: '—' }]);
  });

  it('shows at most the first hundred rows and says so', () => {
    const table = financeTable(Array.from({ length: 130 }, (_, index) => ({ n: index })));
    expect(table.rows).toHaveLength(FINANCE_CHECK_ROWS_MAX);
    expect(table.truncated).toBe(true);
    expect(financeTable([]).rows).toEqual([]);
  });
});
