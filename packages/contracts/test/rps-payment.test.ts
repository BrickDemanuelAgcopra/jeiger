import { describe, expect, it } from 'vitest';

import {
  rpsLoserSplitSteps,
  rpsPaymentConfirmRequestSchema,
  rpsPaymentSplitRequestSchema,
  rpsPaymentViewSchema,
  RPS_MIN_LOSER_PERCENT,
} from '../src/index.js';

/** TASK-211 · `RPS-5` (PRD §12 q1338): the loser's splits and the wire shapes. */
describe('rpsLoserSplitSteps', () => {
  it('keeps the costshare.pct_steps of 50 and up, highest first (100/0 … 50/50)', () => {
    expect(rpsLoserSplitSteps([10, 20, 30, 40, 50, 60, 70, 80, 90, 100])).toEqual([
      100, 90, 80, 70, 60, 50,
    ]);
  });

  it('never offers the loser less than half, a duplicate, or a fraction', () => {
    expect(rpsLoserSplitSteps([25, 50, 50, 75, 100, 62.5, 120])).toEqual([100, 75, 50]);
    expect(Math.min(...rpsLoserSplitSteps([50, 100]))).toBe(RPS_MIN_LOSER_PERCENT);
  });
});

describe('the request and view schemas', () => {
  it('accepts a Yes or a No, and nothing else', () => {
    expect(rpsPaymentConfirmRequestSchema.safeParse({ pay: true }).success).toBe(true);
    expect(rpsPaymentConfirmRequestSchema.safeParse({ pay: 'yes' }).success).toBe(false);
    expect(rpsPaymentConfirmRequestSchema.safeParse({ pay: true, payer: 'me' }).success).toBe(
      false,
    );
  });

  it('refuses a split below half', () => {
    expect(rpsPaymentSplitRequestSchema.safeParse({ loserPct: 70 }).success).toBe(true);
    expect(rpsPaymentSplitRequestSchema.safeParse({ loserPct: 40 }).success).toBe(false);
  });

  it('parses the view the API sends', () => {
    expect(
      rpsPaymentViewSchema.safeParse({
        eventId: 'e2111111-0000-4000-8000-000000000001',
        stage: 'choosing',
        kind: null,
        lost: true,
        loserPct: null,
        splitSteps: [100, 90, 80, 70, 60, 50],
        canCancel: true,
        expiresAt: '2026-11-01T12:00:00.000Z',
      }).success,
    ).toBe(true);
  });
});
