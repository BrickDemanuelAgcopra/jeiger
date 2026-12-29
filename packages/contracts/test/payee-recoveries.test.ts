/**
 * Money to take back from a payee — the arithmetic (TASK-340 · `MON-6`).
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { earningsTotals, offsetRecoveries, recoveryOwedMinor } from '../src/payee-recoveries.js';

const owed = (lostMinor: number, transferredMinor: number, alreadyClaimedMinor = 0): number =>
  recoveryOwedMinor({ lostMinor, transferredMinor, alreadyClaimedMinor });

describe('what a lost charge takes back', () => {
  it('is the charge, but never more than the payee was sent and has not been asked for', () => {
    // A gift of 5 000 whose business was sent 4 500 after commission.
    expect(owed(5000, 4500)).toBe(4500);
    expect(owed(1000, 4500)).toBe(1000);
    expect(owed(5000, 4500, 4500)).toBe(0);
    expect(owed(5000, 4500, 4000)).toBe(500);
    expect(owed(5000, 0)).toBe(0);
  });
});

describe('offsetting a payout', () => {
  it('takes the oldest debt first, and never more than the payout', () => {
    const open = [
      { id: 'old', outstandingMinor: 300 },
      { id: 'new', outstandingMinor: 500 },
    ];
    expect(offsetRecoveries(open, 400)).toEqual({
      deductMinor: 400,
      lines: [
        { recoveryId: 'old', amountMinor: 300 },
        { recoveryId: 'new', amountMinor: 100 },
      ],
    });
    expect(offsetRecoveries(open, 5000)).toMatchObject({ deductMinor: 800 });
    expect(offsetRecoveries(open, 0)).toEqual({ deductMinor: 0, lines: [] });
    expect(offsetRecoveries([], 400)).toEqual({ deductMinor: 0, lines: [] });
  });

  it('leaves the platform whole once the payee’s later payouts add up to the debt', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 1, max: 10_000 }), { minLength: 1, maxLength: 6 }),
        fc.array(fc.integer({ min: 0, max: 8_000 }), { maxLength: 12 }),
        (debts, payouts) => {
          const open = debts.map((amount, index) => ({
            id: `r${String(index)}`,
            outstandingMinor: amount,
          }));
          const totalOwed = debts.reduce((sum, amount) => sum + amount, 0);
          let recovered = 0;
          for (const net of payouts) {
            const plan = offsetRecoveries(open, net);
            // Never more than the payout, and each line within what its debt is owed.
            expect(plan.deductMinor).toBeLessThanOrEqual(net);
            for (const line of plan.lines) {
              const debt = open.find((entry) => entry.id === line.recoveryId);
              expect(line.amountMinor).toBeLessThanOrEqual(debt?.outstandingMinor ?? 0);
              if (debt !== undefined) {
                open[open.indexOf(debt)] = {
                  id: debt.id,
                  outstandingMinor: debt.outstandingMinor - line.amountMinor,
                };
              }
            }
            recovered += plan.deductMinor;
          }
          const paid = payouts.reduce((sum, net) => sum + net, 0);
          // Exactly what the payouts allowed, up to the whole debt and never past it.
          expect(recovered).toBe(Math.min(totalOwed, paid));
          expect(open.every((entry) => entry.outstandingMinor >= 0)).toBe(true);
        },
      ),
    );
  });
});

const earned = (
  currency: string,
  status: string,
  grossMinor: number,
  feeMinor: number,
  heldBackMinor = 0,
) => ({ currency, status, grossMinor, feeMinor, heldBackMinor });

describe('an earnings statement’s totals', () => {
  it('count what went out per currency, show pending apart, and take held-back debts off what was sent', () => {
    expect(
      earningsTotals([
        earned('USD', 'succeeded', 5000, 500),
        earned('USD', 'succeeded', 3000, 300, 1000),
        earned('USD', 'pending', 2000, 200),
        earned('USD', 'failed', 9000, 900),
        earned('CAD', 'succeeded', 1000, 0),
      ]),
    ).toEqual([
      {
        currency: 'CAD',
        grossMinor: 1000,
        feeMinor: 0,
        sentMinor: 1000,
        heldBackMinor: 0,
        pendingMinor: 0,
      },
      {
        currency: 'USD',
        grossMinor: 8000,
        feeMinor: 800,
        sentMinor: 6200,
        heldBackMinor: 1000,
        pendingMinor: 1800,
      },
    ]);
    expect(earningsTotals([])).toEqual([]);
  });
});
