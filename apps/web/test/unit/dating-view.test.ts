/**
 * P72's pure dating helpers (`lib/dating-view.ts`) and the copy they index.
 *
 * The helpers decide nothing the API decides — they choose which sentence says
 * what `DatingMatch` already carries. So the tests are tables: every first-move
 * state has a sentence, every lock reason the contracts can send has one, every
 * verification status and document type has one, and every `can()` step the
 * upgrade notice may be handed is worded. A contracts enum that grows a member
 * fails here rather than rendering a raw key.
 */

import { describe, expect, it } from 'vitest';
import {
  DENY_REASONS,
  ID_DOCUMENT_TYPES,
  MATCH_CHAT_LOCK_REASONS,
  MATCH_FIRST_MOVERS,
  MATCH_STATUSES,
  PERSON_VERIFICATION_STATUSES,
  VERIFICATION_BLOCKED_REASONS,
  type DatingMatch,
  type WalletView,
} from '@jeiger/contracts';

import en from '../../messages/en.json';
import {
  creditsOf,
  firstMoveKey,
  isPipelineStep,
  minutesLeft,
  resetsAtOf,
  splitMinutes,
  timerRunning,
} from '@/lib/dating-view';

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

  it('has a sentence for every key it can return', () => {
    const sentences = en.dating.matches.firstMove as Record<string, string>;
    for (const key of [
      'made',
      'bypass',
      'expired',
      'unmatched',
      'mode_off',
      ...MATCH_FIRST_MOVERS,
    ]) {
      expect(sentences[key], key).toMatch(/\S/u);
    }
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

  it('words every step the upgrade notice can be handed', () => {
    const upgrade = en.dating.upgrade as Record<string, string>;
    for (const step of [...DENY_REASONS, 'other'])
      expect(upgrade[step], step).toMatch(/\{feature\}/u);
  });

  it('reads a quota refusal’s resetsAt only when it is an instant', () => {
    expect(resetsAtOf({ resetsAt: '2026-09-19T00:00:00.000Z' })).toBe('2026-09-19T00:00:00.000Z');
    expect(resetsAtOf({ resetsAt: 'tomorrow' })).toBeUndefined();
    expect(resetsAtOf({ resetsAt: 7 })).toBeUndefined();
    expect(resetsAtOf(undefined)).toBeUndefined();
  });
});

describe('copy coverage for contracts enums', () => {
  it('has a lock sentence for every match chat lock reason', () => {
    const lock = en.dating.matches.lock as Record<string, string>;
    for (const reason of MATCH_CHAT_LOCK_REASONS) expect(lock[reason], reason).toMatch(/\S/u);
  });

  it('has a status label for every match status', () => {
    const status = en.dating.matches.status as Record<string, string>;
    for (const value of MATCH_STATUSES) expect(status[value], value).toMatch(/\S/u);
  });

  it('words every verification status, blocked reason and accepted document', () => {
    const copy = en.settings.verification;
    for (const status of PERSON_VERIFICATION_STATUSES) {
      expect((copy.status as Record<string, string>)[status], status).toMatch(/\S/u);
    }
    for (const reason of VERIFICATION_BLOCKED_REASONS) {
      if (reason === 'already_verified') continue; // drawn as "Verified." instead
      expect((copy.blocked as Record<string, string>)[reason], reason).toMatch(/\S/u);
    }
    for (const type of ID_DOCUMENT_TYPES) {
      expect((copy.id.documents as Record<string, string>)[type], type).toMatch(/\S/u);
    }
  });
});
