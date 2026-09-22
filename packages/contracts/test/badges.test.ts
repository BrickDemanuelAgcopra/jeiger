/**
 * The badge catalogue (`PROF-5`).
 *
 * The same three properties every catalogue in this package is held to — no
 * duplicates, nothing unsourced, and a lookup that refuses an uncatalogued key
 * — plus the two that are specific to badges: a reason is mandatory, and
 * nothing is awarded automatically yet.
 */

import { describe, expect, it } from 'vitest';

import {
  ADMIN_REASON_MIN_LENGTH,
  BADGES,
  BADGE_KEYS,
  BADGE_STATUSES,
  BadgeGrantSchema,
  BadgeRevokeSchema,
  UserBadgeSchema,
  badgeDefinition,
} from '../src/index.js';

describe('the badge catalogue', () => {
  it('has no duplicate keys', () => {
    expect(new Set(BADGE_KEYS).size).toBe(BADGE_KEYS.length);
  });

  it('sources every badge to a document', () => {
    // The rule `config-keys.ts` and `flag-keys.ts` are held to: a key nobody
    // asked for is a feature nobody asked for.
    for (const badge of BADGES) {
      expect(badge.source, badge.key).toMatch(/§|PROF-|VER-/u);
      expect(badge.label.length, badge.key).toBeGreaterThan(0);
    }
  });

  it('names the ones PROF-5 and the feature map actually list', () => {
    expect([...BADGE_KEYS].toSorted()).toEqual([
      'elite_black',
      'elite_gold',
      // P85c · `REV-3`: feature map §16's "first-to-review". Its two siblings
      // in that row — "check-in badges" and "achievements" — are deliberately
      // absent (PRD §12 q621): nothing checks in, and nothing names an
      // achievement.
      'first_to_review',
      'id_verified',
      'meetup_plus',
      'photo_verified',
      // P64 · `RPS-7`: feature map §16's "RPS badges" (PRD §12 q360).
      'rps_first_win',
      'rps_hot_streak',
      'rps_veteran',
      'super_organizer',
    ]);
  });

  it('refuses an uncatalogued key', () => {
    expect(badgeDefinition('elite_gold')?.label).toBe('Elite');
    expect(badgeDefinition('rps_champion')).toBeUndefined();
  });

  it('records where each badge will eventually come from', () => {
    // P18 grants all of them by hand; `awardedBy` is how P22, P26 and P70 claim
    // their rows rather than inventing a second table.
    expect(badgeDefinition('elite_gold')?.awardedBy).toBe('earned');
    expect(badgeDefinition('meetup_plus')?.awardedBy).toBe('plan');
    expect(badgeDefinition('id_verified')?.awardedBy).toBe('verification');
  });
});

describe('grant and revoke', () => {
  const reason = 'ticket 4471 — 2026 Elite cohort';

  it('requires a reason on both, at the same floor as a suspension', () => {
    expect(BadgeGrantSchema.safeParse({ badgeKey: 'elite_gold', reason }).success).toBe(true);
    expect(BadgeGrantSchema.safeParse({ badgeKey: 'elite_gold' }).success).toBe(false);
    expect(BadgeGrantSchema.safeParse({ badgeKey: 'elite_gold', reason: 'ok' }).success).toBe(
      false,
    );
    expect(
      BadgeGrantSchema.safeParse({
        badgeKey: 'elite_gold',
        reason: 'x'.repeat(ADMIN_REASON_MIN_LENGTH),
      }).success,
    ).toBe(true);

    expect(BadgeRevokeSchema.safeParse({ reason }).success).toBe(true);
    expect(BadgeRevokeSchema.safeParse({}).success).toBe(false);
  });

  it('refuses a badge key the catalogue does not have', () => {
    expect(BadgeGrantSchema.safeParse({ badgeKey: 'rps_champion', reason }).success).toBe(false);
  });
});

describe('what a profile shows', () => {
  it('carries no reason and no operator', () => {
    // A badge on a public profile says "Elite", not "granted by operator 4f2".
    const parsed = UserBadgeSchema.safeParse({
      badgeKey: 'elite_gold',
      label: 'Elite',
      status: 'active',
      grantedAt: '2026-09-09T00:00:00.000Z',
      revokedAt: null,
      reason: 'should not be here',
    });

    expect(parsed.success).toBe(false);
  });

  it('keeps `revoked` as a state rather than a deletion', () => {
    expect(BADGE_STATUSES).toEqual(['active', 'revoked']);
    expect(
      UserBadgeSchema.safeParse({
        badgeKey: 'elite_gold',
        label: 'Elite',
        status: 'revoked',
        grantedAt: '2026-01-01T00:00:00.000Z',
        revokedAt: '2026-09-09T00:00:00.000Z',
      }).success,
    ).toBe(true);
  });
});
