/**
 * The dating presentation helpers (`dating-presentation.ts`) — moved from
 * `apps/web/src/lib/dating-view.ts` at P73 so the web and the phone say one
 * thing about one match. The tests moved with them; each client keeps its own
 * copy-coverage test over `FIRST_MOVE_KEYS` and the pipeline steps.
 */

import { describe, expect, it } from 'vitest';

import {
  creditsOf,
  DENY_REASONS,
  FIRST_MOVE_KEYS,
  firstMoveKey,
  isPipelineStep,
  MATCH_FIRST_MOVERS,
  MATCH_STATUSES,
  MATCH_CHAT_LOCK_REASONS,
  minutesLeft,
  resetsAtOf,
  splitMinutes,
  timerRunning,
  type DatingMatch,
  type WalletView,
} from '../src/index.js';

type Shape = Pick<DatingMatch, 'status' | 'firstMove' | 'chat' | 'pausedAt'>;

function match(overrides: Partial<Shape> = {}): Shape {
  return {
    status: 'active',
    firstMove: { mover: 'you', bypass: false, madeAt: null },
    chat: { writable: true, lock: null },
    pausedAt: null,
    ...overrides,
  };
}

describe('firstMoveKey', () => {
  it('names the mover while nobody has written', () => {
    for (const mover of MATCH_FIRST_MOVERS) {
      expect(firstMoveKey(match({ firstMove: { mover, bypass: false, madeAt: null } }))).toBe(
        mover,
      );
    }
  });

  it('says the Opening-Move bypass when a named mover is bypassed', () => {
    expect(firstMoveKey(match({ firstMove: { mover: 'them', bypass: true, madeAt: null } }))).toBe(
      'bypass',
    );
    // "Either" is already either; the bypass adds nothing to say.
    expect(
      firstMoveKey(match({ firstMove: { mover: 'either', bypass: true, madeAt: null } })),
    ).toBe('either');
  });

  it('puts a made move, an ended match and a pause before the rule', () => {
    const made = { mover: 'them' as const, bypass: false, madeAt: '2026-09-18T10:00:00.000Z' };
    expect(firstMoveKey(match({ firstMove: made }))).toBe('made');
    expect(firstMoveKey(match({ status: 'expired' }))).toBe('expired');
    expect(firstMoveKey(match({ status: 'unmatched', firstMove: made }))).toBe('unmatched');
    expect(firstMoveKey(match({ chat: { writable: false, lock: 'mode_off' } }))).toBe('mode_off');
  });
});

describe('the countdown', () => {
  const now = new Date('2026-09-18T12:00:00.000Z');

  it('counts whole minutes and never goes negative', () => {
    expect(minutesLeft('2026-09-19T11:12:30.000Z', now)).toBe(23 * 60 + 12);
    expect(minutesLeft('2026-09-18T11:59:00.000Z', now)).toBe(0);
    expect(splitMinutes(23 * 60 + 12)).toEqual({ hours: 23, minutes: 12 });
    expect(splitMinutes(59)).toEqual({ hours: 0, minutes: 59 });
  });

  it('runs only for an active match nobody has written in, and not while paused', () => {
    expect(timerRunning(match())).toBe(true);
    expect(timerRunning(match({ pausedAt: '2026-09-18T11:00:00.000Z' }))).toBe(false);
    expect(timerRunning(match({ status: 'expired' }))).toBe(false);
    expect(
      timerRunning(
        match({ firstMove: { mover: 'you', bypass: false, madeAt: '2026-09-18T11:00:00.000Z' } }),
      ),
    ).toBe(false);
  });
});

describe('creditsOf', () => {
  const wallet: WalletView = {
    kinds: [
      {
        kind: 'superswipe',
        available: 3,
        allowance: { granted: true, unlimited: false, limit: 3, resetsAt: null },
        lots: [],
      },
      {
        kind: 'spotlight',
        available: 0,
        allowance: { granted: true, unlimited: true, limit: null, resetsAt: null },
        lots: [],
      },
    ],
    ledger: [],
  };

  it('reads the spendable figure, infinity under an unlimited grant, 0 for an absent kind', () => {
    expect(creditsOf(wallet, 'superswipe')).toBe(3);
    expect(creditsOf(wallet, 'spotlight')).toBe(Number.POSITIVE_INFINITY);
    expect(creditsOf(wallet, 'note')).toBe(0);
    expect(creditsOf(null, 'note')).toBeNull();
  });
});

describe('refusal reasons', () => {
  it('tells a pipeline step from a match decision', () => {
    for (const step of DENY_REASONS) expect(isPipelineStep(step)).toBe(true);
    for (const own of [
      'already_moved',
      'limit_reached',
      'not_expired',
      'unconfigured',
      undefined,
    ]) {
      expect(isPipelineStep(own)).toBe(false);
    }
  });

  it('reads a quota refusal’s resetsAt only when it is an instant', () => {
    expect(resetsAtOf({ resetsAt: '2026-09-19T00:00:00.000Z' })).toBe('2026-09-19T00:00:00.000Z');
    expect(resetsAtOf({ resetsAt: 'tomorrow' })).toBeUndefined();
    expect(resetsAtOf({ resetsAt: 7 })).toBeUndefined();
    expect(resetsAtOf(undefined)).toBeUndefined();
  });
});

describe('FIRST_MOVE_KEYS', () => {
  it('lists every key firstMoveKey can return, over every status, mover, bypass and lock', () => {
    const seen = new Set<string>();
    for (const status of MATCH_STATUSES)
      for (const mover of MATCH_FIRST_MOVERS)
        for (const bypass of [false, true])
          for (const madeAt of [null, '2026-09-18T10:00:00.000Z'])
            for (const lock of [null, ...MATCH_CHAT_LOCK_REASONS])
              seen.add(
                firstMoveKey({
                  status,
                  firstMove: { mover, bypass, madeAt },
                  chat: { writable: lock === null, lock },
                }),
              );
    expect([...seen].toSorted()).toEqual([...FIRST_MOVE_KEYS].toSorted());
  });
});
