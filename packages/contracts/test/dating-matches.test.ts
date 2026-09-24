/**
 * The match rules (`DATE-4`; P67 · TASK-067; ADR-075).
 *
 * The rule matrix the task's acceptance names, as tables and as properties:
 * `firstMoveDecision` is antisymmetric (swap the people, swap the answer) and
 * answers "either" whenever the rules name both sides or neither; the chat gate
 * unlocks for exactly the mover until the first message and for both after; an
 * extend never takes a match past `limit` extends; a resume shifts the deadline
 * by exactly the pause.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_INSTANT_MATCH_RULES,
  AdminDatingMatchRulesSchema,
  DatingMatchSchema,
  DatingUnmatchRequestSchema,
  DEFAULT_MATCH_FIRST_MOVE_RULES,
  extendDecision,
  extendedExpiresAt,
  firstMoveBypass,
  firstMoveDecision,
  GATED_CONVERSATION_KINDS,
  MATCH_CHAT_LOCK_REASONS,
  MATCH_EXTEND_REFUSALS,
  MATCH_RULE_INPUT_FIELD_KEYS,
  MATCH_STATUSES,
  matchChatDecision,
  matchExpiresAt,
  matchExpiringNoticeAt,
  MatchFirstMoveRulesSchema,
  matchPairOf,
  matchTimerLapsed,
  matchTimerRunning,
  PROFILE_FIELDS,
  rematchDecision,
  resumedExpiresAt,
  type MatchFirstMoveRules,
  type MatchPartyFacts,
  type MatchRelation,
} from '../src/index.js';

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const NOW = new Date('2026-09-17T12:00:00.000Z');

/** Bumble's documented rule, written against keys an administrator might choose. */
const HETERO_RULE: MatchFirstMoveRules = {
  rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
};

const woman: MatchPartyFacts = { gender: 'woman', orientations: ['straight'] };
const man: MatchPartyFacts = { gender: 'man', orientations: ['straight'] };
const nonbinary: MatchPartyFacts = { gender: 'nonbinary', orientations: [] };
const unanswered: MatchPartyFacts = { gender: undefined, orientations: [] };

function match(overrides: Partial<MatchRelation> = {}): MatchRelation {
  return {
    status: 'active',
    userA: A,
    userB: B,
    firstMover: A,
    firstMoveBypass: false,
    firstMessageAt: null,
    expiresAt: new Date(NOW.getTime() + 24 * 3_600_000).toISOString(),
    pausedAt: null,
    extendCount: 0,
    ...overrides,
  };
}

describe('the catalogue', () => {
  it('names three statuses, four lock reasons and the three rule inputs', () => {
    expect(MATCH_STATUSES).toEqual(['active', 'expired', 'unmatched']);
    expect(MATCH_CHAT_LOCK_REASONS).toEqual(['first_move', 'expired', 'unmatched', 'mode_off']);
    expect(MATCH_RULE_INPUT_FIELD_KEYS).toEqual(['gender', 'orientation', 'opening_moves']);
  });

  it('reads rule inputs that exist in the profile catalogue', () => {
    const keys = new Set(PROFILE_FIELDS.map((field) => field.key));
    for (const key of MATCH_RULE_INPUT_FIELD_KEYS) expect(keys.has(key)).toBe(true);
  });

  it('gates exactly the match kind', () => {
    expect(GATED_CONVERSATION_KINDS).toEqual(['match']);
  });

  it('orders a pair and refuses a person matched with themselves', () => {
    expect(matchPairOf(B, A)).toEqual({ userA: A, userB: B });
    expect(matchPairOf(A, B)).toEqual({ userA: A, userB: B });
    expect(() => matchPairOf(A, A)).toThrow(/two different people/u);
  });
});

describe('match.first_move_rules', () => {
  it('ships with no rule, so either party may move first', () => {
    expect(DEFAULT_MATCH_FIRST_MOVE_RULES).toEqual({ rules: [] });
    expect(MatchFirstMoveRulesSchema.parse(DEFAULT_MATCH_FIRST_MOVE_RULES)).toEqual({ rules: [] });
    expect(firstMoveDecision(woman, man, DEFAULT_MATCH_FIRST_MOVE_RULES)).toBeNull();
  });

  it('refuses a selector that names neither list — it would match everyone', () => {
    expect(
      MatchFirstMoveRulesSchema.safeParse({ rules: [{ mover: {}, other: { genders: ['man'] } }] })
        .success,
    ).toBe(false);
    expect(MatchFirstMoveRulesSchema.safeParse(HETERO_RULE).success).toBe(true);
    expect(MatchFirstMoveRulesSchema.safeParse({ rules: [], extra: 1 }).success).toBe(false);
  });
});

describe('firstMoveDecision — the rule matrix', () => {
  it.each([
    ['woman × man → the woman', woman, man, 'a'],
    ['man × woman → the woman (b)', man, woman, 'b'],
    ['woman × woman → either (both sides match the mover, neither the other)', woman, woman, null],
    ['man × man → either', man, man, null],
    ['nonbinary × man → either (unlisted gender)', nonbinary, man, null],
    ['woman × nonbinary → either', woman, nonbinary, null],
    ['unanswered × man → either', unanswered, man, null],
  ] as const)('%s', (_label, a, b, expected) => {
    expect(firstMoveDecision(a, b, HETERO_RULE)).toBe(expected);
  });

  it('reads orientation when a rule names it', () => {
    const rules: MatchFirstMoveRules = {
      rules: [
        {
          mover: { genders: ['woman'], orientations: ['straight'] },
          other: { genders: ['man'], orientations: ['straight'] },
        },
      ],
    };
    expect(firstMoveDecision(woman, man, rules)).toBe('a');
    const bi: MatchPartyFacts = { gender: 'man', orientations: ['bisexual'] };
    expect(firstMoveDecision(woman, bi, rules)).toBeNull();
    const biAndStraight: MatchPartyFacts = {
      gender: 'man',
      orientations: ['bisexual', 'straight'],
    };
    expect(firstMoveDecision(woman, biAndStraight, rules)).toBe('a');
  });

  it('answers either when two rules disagree about one pair', () => {
    const rules: MatchFirstMoveRules = {
      rules: [
        { mover: { genders: ['woman'] }, other: { genders: ['man'] } },
        { mover: { genders: ['man'] }, other: { genders: ['woman'] } },
      ],
    };
    expect(firstMoveDecision(woman, man, rules)).toBeNull();
  });

  const partyArb = fc.record({
    gender: fc.option(fc.constantFrom('woman', 'man', 'nonbinary', 'other'), { nil: undefined }),
    orientations: fc.uniqueArray(fc.constantFrom('straight', 'gay', 'bisexual', 'queer'), {
      maxLength: 3,
    }),
  });
  const selectorArb = fc
    .record({
      genders: fc.option(
        fc.uniqueArray(fc.constantFrom('woman', 'man', 'nonbinary'), {
          minLength: 1,
          maxLength: 3,
        }),
        { nil: undefined },
      ),
      orientations: fc.option(
        fc.uniqueArray(fc.constantFrom('straight', 'gay', 'bisexual'), {
          minLength: 1,
          maxLength: 3,
        }),
        { nil: undefined },
      ),
    })
    .filter((selector) => selector.genders !== undefined || selector.orientations !== undefined)
    .map((selector) => {
      const built: { genders?: string[]; orientations?: string[] } = {};
      if (selector.genders !== undefined) built.genders = selector.genders;
      if (selector.orientations !== undefined) built.orientations = selector.orientations;
      return built;
    });
  const rulesArb = fc.record({
    rules: fc.array(fc.record({ mover: selectorArb, other: selectorArb }), { maxLength: 4 }),
  });

  it('is antisymmetric: swapping the two people swaps the answer', () => {
    fc.assert(
      fc.property(partyArb, partyArb, rulesArb, (a, b, rules) => {
        const forward = firstMoveDecision(a, b, rules);
        const backward = firstMoveDecision(b, a, rules);
        if (forward === null) expect(backward).toBeNull();
        else expect(backward).toBe(forward === 'a' ? 'b' : 'a');
      }),
    );
  });

  it('never names a mover for two people with identical facts', () => {
    fc.assert(
      fc.property(partyArb, rulesArb, (party, rules) => {
        expect(firstMoveDecision(party, { ...party }, rules)).toBeNull();
      }),
    );
  });

  it('never names a mover under the shipped default, whatever the people', () => {
    fc.assert(
      fc.property(partyArb, partyArb, (a, b) => {
        expect(firstMoveDecision(a, b, DEFAULT_MATCH_FIRST_MOVE_RULES)).toBeNull();
      }),
    );
  });
});

describe('firstMoveBypass — the Opening-Move bypass', () => {
  it.each([
    ['a mover with an Opening Move under the flag', 'a', true, true, true],
    ['a mover with an Opening Move, flag off', 'a', true, false, false],
    ['a mover without one', 'a', false, true, false],
    ['no mover — nothing to bypass', null, true, true, false],
  ] as const)('%s', (_label, mover, moverHasOpeningMove, openingMovesOn, expected) => {
    expect(firstMoveBypass({ mover, moverHasOpeningMove, openingMovesOn })).toBe(expected);
  });
});

describe('matchChatDecision — who may write, and when', () => {
  const effects = { chatsWritable: false };

  it('lets only the mover write before the first message, and both after', () => {
    expect(matchChatDecision(match(), A, NOW, effects)).toEqual({ allowed: true });
    expect(matchChatDecision(match(), B, NOW, effects)).toEqual({
      allowed: false,
      reason: 'first_move',
    });
    const moved = match({ firstMessageAt: NOW.toISOString() });
    expect(matchChatDecision(moved, A, NOW, effects)).toEqual({ allowed: true });
    expect(matchChatDecision(moved, B, NOW, effects)).toEqual({ allowed: true });
  });

  it('lets either write when there is no mover or the bypass holds', () => {
    expect(matchChatDecision(match({ firstMover: null }), B, NOW, effects)).toEqual({
      allowed: true,
    });
    expect(matchChatDecision(match({ firstMoveBypass: true }), B, NOW, effects)).toEqual({
      allowed: true,
    });
  });

  it('closes an expired, unmatched or lapsed match for everybody', () => {
    for (const who of [A, B]) {
      expect(matchChatDecision(match({ status: 'expired' }), who, NOW, effects)).toEqual({
        allowed: false,
        reason: 'expired',
      });
      expect(matchChatDecision(match({ status: 'unmatched' }), who, NOW, effects)).toEqual({
        allowed: false,
        reason: 'unmatched',
      });
      // The deadline is a column; a job that has not run yet changes nothing.
      const lapsed = match({ expiresAt: new Date(NOW.getTime() - 1).toISOString() });
      expect(matchChatDecision(lapsed, who, NOW, effects)).toEqual({
        allowed: false,
        reason: 'expired',
      });
    }
  });

  it('a lapsed deadline does not close a match somebody already wrote to', () => {
    const moved = match({
      expiresAt: new Date(NOW.getTime() - 1).toISOString(),
      firstMessageAt: new Date(NOW.getTime() - 2).toISOString(),
    });
    expect(matchChatDecision(moved, B, NOW, effects)).toEqual({ allowed: true });
  });

  it('a paused match follows dating.mode_off_effects.chatsWritable', () => {
    const paused = match({ pausedAt: NOW.toISOString(), firstMover: null });
    expect(matchChatDecision(paused, A, NOW, { chatsWritable: false })).toEqual({
      allowed: false,
      reason: 'mode_off',
    });
    expect(matchChatDecision(paused, A, NOW, { chatsWritable: true })).toEqual({ allowed: true });
  });

  it('a paused match is not lapsed by a deadline it stopped counting towards', () => {
    const paused = match({
      pausedAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() - 1).toISOString(),
    });
    expect(matchTimerLapsed(paused, NOW)).toBe(false);
    expect(matchTimerRunning(paused, NOW)).toBe(false);
    expect(matchChatDecision(paused, A, NOW, { chatsWritable: true })).toEqual({ allowed: true });
  });
});

describe('extendDecision and rematchDecision', () => {
  it('extends a running window up to the limit and names every refusal', () => {
    expect(extendDecision(match(), 2, NOW)).toBe('extend');
    expect(extendDecision(match({ extendCount: 1 }), 2, NOW)).toBe('extend');
    expect(extendDecision(match({ extendCount: 2 }), 2, NOW)).toBe('limit_reached');
    expect(extendDecision(match({ status: 'expired' }), 2, NOW)).toBe('not_active');
    expect(extendDecision(match({ firstMessageAt: NOW.toISOString() }), 2, NOW)).toBe(
      'already_moved',
    );
    expect(extendDecision(match({ pausedAt: NOW.toISOString() }), 2, NOW)).toBe('paused');
    expect(
      extendDecision(match({ expiresAt: new Date(NOW.getTime() - 1).toISOString() }), 2, NOW),
    ).toBe('expired');
    expect(MATCH_EXTEND_REFUSALS).toEqual([
      'not_active',
      'already_moved',
      'expired',
      'paused',
      'limit_reached',
    ]);
  });

  it('never allows more than `limit` extends, whatever the history', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 20 }),
        (limit, count) => {
          const decision = extendDecision(match({ extendCount: count }), limit, NOW);
          expect(decision === 'extend').toBe(count < limit);
        },
      ),
    );
  });

  it('rematches an expired match only', () => {
    expect(rematchDecision(match({ status: 'expired' }))).toBe('rematch');
    expect(rematchDecision(match())).toBe('not_expired');
    expect(rematchDecision(match({ status: 'unmatched' }))).toBe('unmatched');
  });
});

describe('timer arithmetic', () => {
  it('adds hours to the instant it is given', () => {
    expect(matchExpiresAt(NOW, 24).toISOString()).toBe('2026-09-18T12:00:00.000Z');
    expect(extendedExpiresAt(matchExpiresAt(NOW, 24), 72).toISOString()).toBe(
      '2026-09-21T12:00:00.000Z',
    );
  });

  it('shifts a resumed deadline by exactly the pause, never backwards', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000_000 }),
        fc.integer({ min: -1_000, max: 1_000_000_000 }),
        (expiresIn, pausedFor) => {
          const expiresAt = new Date(NOW.getTime() + expiresIn);
          const pausedAt = new Date(NOW.getTime() - pausedFor);
          const resumed = resumedExpiresAt(expiresAt, pausedAt, NOW);
          expect(resumed.getTime() - expiresAt.getTime()).toBe(Math.max(0, pausedFor));
        },
      ),
    );
  });

  it('fires the expiring notice before the deadline, or not at all', () => {
    const expiresAt = matchExpiresAt(NOW, 24);
    expect(matchExpiringNoticeAt(expiresAt, 2, NOW)?.toISOString()).toBe(
      '2026-09-18T10:00:00.000Z',
    );
    expect(matchExpiringNoticeAt(expiresAt, 24, NOW)).toBeNull();
    expect(matchExpiringNoticeAt(expiresAt, 48, NOW)).toBeNull();
  });
});

describe('wire shapes', () => {
  it('parses a match view and rejects an unknown key', () => {
    const view = {
      id: A,
      otherUserId: B,
      status: 'active',
      conversationId: B,
      firstMove: { mover: 'you', bypass: false, madeAt: null },
      expiresAt: NOW.toISOString(),
      pausedAt: null,
      extend: { count: 0, limit: null, hours: 72, allowed: false, reason: 'unconfigured' },
      rematch: { count: 0, allowed: false, reason: 'not_expired' },
      chat: { writable: true, lock: null },
      counterpartAway: null,
      // P87c: how this match was made. A mutual like names no event.
      origin: 'mutual_like',
      originEventId: null,
      createdAt: NOW.toISOString(),
    };
    expect(DatingMatchSchema.parse(view)).toEqual(view);
    // P71: the other person's Away status, a catalogue key and an end (or none).
    const away = { ...view, counterpartAway: { statusKey: 'travelling', until: null } };
    expect(DatingMatchSchema.parse(away)).toEqual(away);
    expect(DatingMatchSchema.safeParse({ ...view, otherName: 'x' }).success).toBe(false);
    // P87c: a scan names the event the two people were at.
    const scanned = { ...view, origin: 'event_qr', originEventId: A };
    expect(DatingMatchSchema.parse(scanned)).toEqual(scanned);
    expect(DatingMatchSchema.safeParse({ ...view, origin: 'swipe' }).success).toBe(false);
  });

  it('accepts an unmatch with or without a report', () => {
    expect(DatingUnmatchRequestSchema.parse({})).toEqual({});
    expect(DatingUnmatchRequestSchema.parse({ report: { reason: 'harassment' } })).toEqual({
      report: { reason: 'harassment' },
    });
    expect(DatingUnmatchRequestSchema.safeParse({ report: { reason: '' } }).success).toBe(false);
  });

  it('describes the admin view as explained, never edited', () => {
    const view = AdminDatingMatchRulesSchema.parse({
      timers: {
        defaultExpiryHours: 24,
        extendHours: 72,
        extendLimit: { key: 'match.extend_limit', configured: false, rows: [] },
        expiringNoticeHours: { key: 'match.expiring_notice_hours', configured: false, rows: [] },
        pausedWhenModeOff: true,
        chatsWritableWhenModeOff: false,
        editor: '/admin/config',
      },
      firstMove: {
        key: 'match.first_move_rules',
        rules: { rules: [] },
        inputs: ['gender', 'orientation', 'opening_moves'],
        openingMovesFlag: 'opening_moves',
        editor: '/admin/config',
        flagEditor: '/admin/flags',
      },
      grants: { extend: 'dating.extend', rematch: 'dating.rematch', editor: '/admin/plans' },
      // P87c: Instant Match, explained on the same page and edited on neither.
      instantMatch: {
        key: 'dating.instant_match_rules',
        rules: DEFAULT_INSTANT_MATCH_RULES,
        rows: [],
        flagKey: 'instant_match',
        featureKey: null,
        editor: '/admin/config',
        flagEditor: '/admin/flags',
      },
    });
    expect(view.grants.editor).toBe('/admin/plans');
    // §29 sells no tier of Instant Match, so the console has no key to show.
    expect(view.instantMatch.featureKey).toBeNull();
  });
});
