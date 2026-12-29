/**
 * Reading the "budget per location" form (TASK-335 · `ADS-5`).
 */

import { describe, expect, it } from 'vitest';

import { boxFromMinor, readLocationBudgetsForm } from '@/lib/organization-location-budgets';

const LOC_A = '10c10c10-0000-4000-8000-000000000011';
const LOC_B = '10c10c10-0000-4000-8000-000000000012';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  return data;
}

describe('the budget per location form', () => {
  it('reads each filled box in minor units and skips an empty one', () => {
    expect(
      readLocationBudgetsForm(
        form({ organizationId: 'x', [`budget:${LOC_A}`]: '12.50', [`budget:${LOC_B}`]: '  ' }),
        'USD',
      ),
    ).toEqual({ ok: true, budgets: [{ businessId: LOC_A, dailyBudgetMinor: 1250 }] });
  });

  it('reads a currency with no decimals as whole units', () => {
    expect(readLocationBudgetsForm(form({ [`budget:${LOC_A}`]: '500' }), 'JPY')).toEqual({
      ok: true,
      budgets: [{ businessId: LOC_A, dailyBudgetMinor: 500 }],
    });
  });

  it('names the box whose amount is zero or not an amount', () => {
    const read = readLocationBudgetsForm(
      form({ [`budget:${LOC_A}`]: '0', [`budget:${LOC_B}`]: 'lots' }),
      'USD',
    );
    expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual([
      `budget:${LOC_A}`,
      `budget:${LOC_B}`,
    ]);
  });

  it('ignores a box that names no location', () => {
    expect(readLocationBudgetsForm(form({ 'budget:not-an-id': '5' }), 'USD')).toEqual({
      ok: true,
      budgets: [],
    });
  });

  it('shows a saved amount the way it is typed', () => {
    expect(boxFromMinor(1250, 'USD')).toBe('12.50');
    expect(boxFromMinor(500, 'JPY')).toBe('500');
    expect(boxFromMinor(undefined, 'USD')).toBe('');
  });
});
