/**
 * Liked You, Notes, SuperSwipe, Spotlight and Discover — the pure rules
 * (`DATE-5`, `DATE-3`; P68 · TASK-068; ADR-076).
 *
 * The acceptance "blurred vs full response shape" is asserted twice: here, as
 * a property of the two schemas (a blurred item cannot carry an id, a name or
 * a Note, whatever a server tries to put in it), and in the API's suite over
 * the rows.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  compareLikedYou,
  DatingLikedYouBlurredItemSchema,
  DatingLikedYouPageSchema,
  DatingNoteRequestSchema,
  DEFAULT_DATING_WEIGHTS,
  discoverDayOf,
  isoToZonedLocal,
  likedYouOrder,
  rankCandidates,
  shiftLocalDate,
  signalDecision,
  spotlightWindow,
  type RankableCandidate,
} from '../src/index.js';

const at = (minutes: number): string => new Date(Date.UTC(2026, 8, 18, 12, minutes)).toISOString();

function candidate(userId: string, overrides: Partial<RankableCandidate> = {}): RankableCandidate {
  return {
    userId,
    distanceKm: 1,
    updatedAtMs: 0,
    interests: [],
    verified: false,
    priority: false,
    likedYou: false,
    ...overrides,
  };
}

describe('signalDecision', () => {
  const like = { action: 'like' as const, undoneAt: null };
  const pass = { action: 'pass' as const, undoneAt: null };
  const undone = { action: 'pass' as const, undoneAt: '2026-09-18T10:00:00.000Z' };

  it.each([
    [null, null, 'superswipe', 'write'],
    [undone, null, 'note', 'write'],
    [like, 'superswipe', 'superswipe', 'idempotent'],
    [like, 'note', 'note', 'idempotent'],
    [like, null, 'superswipe', 'already_liked'],
    [like, 'note', 'superswipe', 'already_liked'],
    [pass, null, 'note', 'already_swiped'],
  ] as const)('%o with %s asked for %s → %s', (current, signal, requested, expected) => {
    expect(signalDecision(current, signal, requested)).toBe(expected);
  });

  it('refuses an empty or over-long Note body before any config is read', () => {
    const target = '00000000-0000-4000-8000-000000000001';
    expect(DatingNoteRequestSchema.safeParse({ targetId: target, text: '   ' }).success).toBe(
      false,
    );
    expect(
      DatingNoteRequestSchema.safeParse({ targetId: target, text: 'x'.repeat(1_001) }).success,
    ).toBe(false);
    expect(DatingNoteRequestSchema.parse({ targetId: target, text: ' hi ' })).toEqual({
      targetId: target,
      text: 'hi',
      anchor: null,
    });
  });
});

describe('Liked You order', () => {
  it('lists Notes and SuperSwipes before plain likes, then newest first', () => {
    const ordered = likedYouOrder([
      { likerId: 'plain-new', signal: null, likedAt: at(59) },
      { likerId: 'note-old', signal: 'note', likedAt: at(1) },
      { likerId: 'star-new', signal: 'superswipe', likedAt: at(30) },
      { likerId: 'plain-old', signal: null, likedAt: at(0) },
    ]);
    expect(ordered.map((item) => item.likerId)).toEqual([
      'star-new',
      'note-old',
      'plain-new',
      'plain-old',
    ]);
  });

  it('is a total order', () => {
    const item = fc.record({
      likerId: fc.uuid(),
      signal: fc.constantFrom(null, 'note' as const, 'superswipe' as const),
      likedAt: fc.integer({ min: 0, max: 1_000 }).map((m) => at(m)),
    });
    fc.assert(
      fc.property(item, item, (a, b) => {
        const ab = compareLikedYou(a, b);
        const ba = compareLikedYou(b, a);
        expect(Math.sign(ab)).toBe(-Math.sign(ba));
        if (ab === 0) expect(a.likerId).toBe(b.likerId);
      }),
    );
  });
});

describe('Liked You shapes — blurred vs full', () => {
  const full = {
    userId: '00000000-0000-4000-8000-000000000002',
    displayName: 'Ada',
    age: 30,
    distanceKm: 4,
    verified: true,
    signal: 'note',
    note: { text: 'Great photo', anchor: { kind: 'photo', id: 'm1' } },
    likedAt: '2026-09-18T12:00:00.000Z',
  };

  it('accepts a full item only on a full page', () => {
    expect(
      DatingLikedYouPageSchema.safeParse({
        mode: 'full',
        total: 1,
        items: [full],
        nextCursor: null,
      }).success,
    ).toBe(true);
    expect(
      DatingLikedYouPageSchema.safeParse({
        mode: 'blurred',
        total: 1,
        items: [full],
        nextCursor: null,
        reason: 'plan',
      }).success,
    ).toBe(false);
  });

  it('refuses any identifying field on a blurred item', () => {
    for (const field of [
      'userId',
      'displayName',
      'age',
      'distanceKm',
      'verified',
      'note',
    ] as const) {
      const leaked = { signal: null, likedAt: full.likedAt, [field]: full[field] };
      expect(DatingLikedYouBlurredItemSchema.safeParse(leaked).success, field).toBe(false);
    }
  });

  it('never pages a blurred grid', () => {
    expect(
      DatingLikedYouPageSchema.safeParse({
        mode: 'blurred',
        total: 30,
        items: [],
        nextCursor: 'abc',
        reason: 'plan',
      }).success,
    ).toBe(false);
  });
});

describe('Spotlight', () => {
  const now = new Date('2026-09-18T12:00:00.000Z');

  it('starts now when nothing runs, and queues behind a running window', () => {
    expect(spotlightWindow(null, now, 30)).toEqual({
      startsAt: now,
      endsAt: new Date('2026-09-18T12:30:00.000Z'),
    });
    const running = new Date('2026-09-18T12:10:00.000Z');
    expect(spotlightWindow(running, now, 30)).toEqual({
      startsAt: running,
      endsAt: new Date('2026-09-18T12:40:00.000Z'),
    });
    expect(spotlightWindow(new Date('2026-09-18T11:00:00.000Z'), now, 30).startsAt).toEqual(now);
  });

  it('lifts a spotlighted candidate out of a pool that scores zero', () => {
    const pool = ['a', 'b', 'c', 'd'].map((id) => candidate(id));
    pool.push(candidate('boosted', { spotlight: true }));
    const ranked = rankCandidates(
      pool,
      DEFAULT_DATING_WEIGHTS,
      'seed',
      { interests: [] },
      {
        spotlightMultiplier: 2,
      },
    );
    expect(ranked[0]?.userId).toBe('boosted');
  });

  it('a window bought from a boost pack ranks at its own multiplier, with or without the region’s (TASK-092g)', () => {
    const pool = ['a', 'b', 'c'].map((id) => candidate(id));
    pool.push(candidate('pack', { spotlight: true, spotlightMultiplier: 3 }));
    pool.push(candidate('regional', { spotlight: true }));
    const weights = { ...DEFAULT_DATING_WEIGHTS, recency: 1 };
    // No regional multiplier: only the pack's window is boosted.
    const alone = rankCandidates(pool, DEFAULT_DATING_WEIGHTS, 'seed', { interests: [] });
    expect(alone[0]?.userId).toBe('pack');
    expect(alone.find((entry) => entry.userId === 'regional')?.score).toBe(0);
    // With one, the pack's own multiplier still decides its score.
    const both = rankCandidates(
      pool,
      weights,
      'seed',
      { interests: [] },
      { spotlightMultiplier: 2 },
    );
    const scoreOf = (id: string) => both.find((entry) => entry.userId === id)?.score ?? NaN;
    const baseOf = (id: string) =>
      rankCandidates(
        ['a', 'b', 'c', 'pack', 'regional'].map((userId) => candidate(userId)),
        weights,
        'seed',
        { interests: [] },
      ).find((entry) => entry.userId === id)?.score ?? NaN;
    expect(scoreOf('pack')).toBeCloseTo((1 + baseOf('pack')) * 3);
    expect(scoreOf('regional')).toBeCloseTo((1 + baseOf('regional')) * 2);
  });

  it('changes nothing without a multiplier, or with a pool that has no spotlight', () => {
    fc.assert(
      fc.property(
        fc.array(fc.uuid(), { minLength: 1, maxLength: 20 }),
        fc.string(),
        (ids, seed) => {
          const unique = [...new Set(ids)];
          const plain = unique.map((id) => candidate(id));
          const flagged = unique.map((id) => candidate(id, { spotlight: true }));
          const before = rankCandidates(plain, DEFAULT_DATING_WEIGHTS, seed, { interests: [] });
          expect(
            rankCandidates(flagged, DEFAULT_DATING_WEIGHTS, seed, { interests: [] }).map(
              (r) => r.userId,
            ),
          ).toEqual(before.map((r) => r.userId));
          expect(
            rankCandidates(
              plain,
              DEFAULT_DATING_WEIGHTS,
              seed,
              { interests: [] },
              {
                spotlightMultiplier: 3,
              },
            ).map((r) => r.userId),
          ).toEqual(before.map((r) => r.userId));
        },
      ),
    );
  });

  it('keeps a Premium+ candidate above an unboosted one and multiplies, never adds', () => {
    const ranked = rankCandidates(
      [candidate('priority', { priority: true }), candidate('boosted', { spotlight: true })],
      DEFAULT_DATING_WEIGHTS,
      'seed',
      { interests: [] },
      { spotlightMultiplier: 1.5 },
    );
    // priority scores 1; the boost scores (1 + 0) × 1.5 = 1.5.
    expect(ranked.map((r) => [r.userId, r.score])).toEqual([
      ['boosted', 1.5],
      ['priority', 1],
    ]);
  });
});

describe('Discover day', () => {
  it('is yesterday before the refresh time and today from it', () => {
    expect(discoverDayOf({ date: '2026-09-18', time: '08:59' }, '09:00')).toBe('2026-09-17');
    expect(discoverDayOf({ date: '2026-09-18', time: '09:00' }, '09:00')).toBe('2026-09-18');
    expect(discoverDayOf({ date: '2026-03-01', time: '00:00' }, '09:00')).toBe('2026-02-28');
    expect(() => discoverDayOf({ date: '2026-09-18', time: '10:00' }, '9:00')).toThrow(RangeError);
  });

  it('shifts calendar dates across months and leap days', () => {
    expect(shiftLocalDate('2028-03-01', -1)).toBe('2028-02-29');
    expect(shiftLocalDate('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('changes exactly once per local day, at the refresh time, across DST in the real zone reader', () => {
    // Europe/Berlin springs forward on 2026-03-29 and falls back on 2026-10-25.
    for (const [from, to] of [
      ['2026-03-27T00:00:00.000Z', '2026-04-01T00:00:00.000Z'],
      ['2026-10-23T00:00:00.000Z', '2026-10-28T00:00:00.000Z'],
    ] as const) {
      const changes: string[] = [];
      let previous: string | undefined;
      for (let ms = Date.parse(from); ms < Date.parse(to); ms += 15 * 60_000) {
        const instant = new Date(ms).toISOString();
        const local = isoToZonedLocal(instant, 'Europe/Berlin');
        if (local === undefined) throw new Error('zone unknown');
        const day = discoverDayOf(local, '09:00');
        if (previous !== undefined && day !== previous) changes.push(`${instant} ${local.time}`);
        previous = day;
      }
      expect(changes.length).toBe(5);
      for (const change of changes) expect(change.endsWith(' 09:00')).toBe(true);
    }
  });
});
