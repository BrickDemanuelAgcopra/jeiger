/**
 * Reconciling provider-reported ordering claims (TASK-106i · q882; ADR-167):
 * the per-line rule and the statement's shape.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DECIDING_STATEMENT_OUTCOMES,
  ORDERING_RECONCILIATIONS,
  ORDERING_STATEMENT_OUTCOMES,
  OrderingStatementInputSchema,
  OrderingStatementSchema,
  orderingStatementCountsOf,
  orderingStatementOutcomeOf,
  type ReconcilableOrder,
} from '../src/index.js';

const claim: ReconcilableOrder = {
  status: 'completed',
  reconciliation: 'unreconciled',
  commissionMinor: 250,
  currency: 'USD',
};
const accepted = { verdict: 'accepted' as const, commissionMinor: 250, currency: 'USD' };

describe('orderingStatementOutcomeOf', () => {
  it('settles an accepted claim at the recorded commission', () => {
    expect(orderingStatementOutcomeOf(claim, accepted)).toBe('settled');
  });

  it('rejects a disputed claim whatever commission the line names', () => {
    expect(
      orderingStatementOutcomeOf(claim, {
        verdict: 'rejected',
        commissionMinor: 0,
        currency: 'EUR',
      }),
    ).toBe('rejected');
  });

  it('leaves a claim accepted at another figure pending as a mismatch', () => {
    expect(orderingStatementOutcomeOf(claim, { ...accepted, commissionMinor: 249 })).toBe(
      'mismatch',
    );
    expect(orderingStatementOutcomeOf(claim, { ...accepted, currency: 'CAD' })).toBe('mismatch');
  });

  it('names an order nobody recorded, a cancelled one, and one already decided', () => {
    expect(orderingStatementOutcomeOf(null, accepted)).toBe('unknown_order');
    expect(orderingStatementOutcomeOf({ ...claim, status: 'cancelled' }, accepted)).toBe(
      'cancelled',
    );
    expect(orderingStatementOutcomeOf({ ...claim, reconciliation: 'settled' }, accepted)).toBe(
      'already_reconciled',
    );
  });

  it('decides a claim at most once: a decided claim never decides again', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ORDERING_RECONCILIATIONS),
        fc.constantFrom('completed' as const, 'cancelled' as const),
        fc.constantFrom('accepted' as const, 'rejected' as const),
        fc.integer({ min: 0, max: 1_000 }),
        fc.constantFrom('USD', 'EUR'),
        (reconciliation, status, verdict, commissionMinor, currency) => {
          const outcome = orderingStatementOutcomeOf(
            { ...claim, reconciliation, status },
            { verdict, commissionMinor, currency },
          );
          if (reconciliation !== 'unreconciled') expect(outcome).toBe('already_reconciled');
          if (DECIDING_STATEMENT_OUTCOMES.includes(outcome)) {
            expect(reconciliation).toBe('unreconciled');
            expect(status).toBe('completed');
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('the statement shape', () => {
  const statement = {
    provider: 'courier',
    reference: 'ST-2026-09',
    periodStart: '2026-09-01',
    periodEnd: '2026-09-30',
    lines: [{ providerOrderId: 'o-1', verdict: 'accepted', commissionMinor: 250, currency: 'USD' }],
  };

  it('accepts a statement and refuses a backwards period or a repeated order', () => {
    expect(OrderingStatementInputSchema.safeParse(statement).success).toBe(true);
    expect(
      OrderingStatementInputSchema.safeParse({ ...statement, periodEnd: '2026-08-31' }).success,
    ).toBe(false);
    expect(
      OrderingStatementInputSchema.safeParse({
        ...statement,
        lines: [statement.lines[0], statement.lines[0]],
      }).success,
    ).toBe(false);
    expect(OrderingStatementInputSchema.safeParse({ ...statement, lines: [] }).success).toBe(false);
    expect(OrderingStatementInputSchema.safeParse({ ...statement, extra: 1 }).success).toBe(false);
  });

  it('counts every outcome, zero included', () => {
    const counts = orderingStatementCountsOf(['settled', 'settled', 'mismatch']);
    expect(counts).toEqual({
      settled: 2,
      rejected: 0,
      mismatch: 1,
      unknown_order: 0,
      already_reconciled: 0,
      cancelled: 0,
    });
    expect(Object.keys(counts).toSorted()).toEqual([...ORDERING_STATEMENT_OUTCOMES].toSorted());
    expect(
      OrderingStatementSchema.safeParse({
        id: '00000000-0000-4000-8000-000000000001',
        provider: 'courier',
        partnerId: '00000000-0000-4000-8000-000000000002',
        reference: 'ST-2026-09',
        periodStart: '2026-09-01',
        periodEnd: '2026-09-30',
        counts,
        createdAt: '2026-10-01T00:00:00.000Z',
        lines: [],
      }).success,
    ).toBe(true);
  });
});
