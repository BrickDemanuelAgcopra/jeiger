/**
 * `PROF-6`'s pure vocabulary (P87d · TASK-087d).
 *
 * Four things worth proving here, because each of them is a rule two surfaces
 * apply or a number a console prints: the link builder refuses everything it
 * was not handed, the expiry is arithmetic on a config row, the refusal
 * catalogues are complete in both directions, and an unmeasured rate is `null`
 * rather than zero.
 */

import { describe, expect, it } from 'vitest';
import {
  buildRecommendationLinks,
  DEFAULT_PROFILE_RECOMMENDATION_RULES,
  looksLikeRecommendationToken,
  ProfileRecommendationRulesSchema,
  RECOMMENDATION_LINK_MESSAGES,
  RECOMMENDATION_LINK_REFUSALS,
  RECOMMENDATION_MINT_MESSAGES,
  RECOMMENDATION_MINT_REFUSALS,
  RECOMMENDATION_PATH,
  recommendationExpiresAt,
  REFERRAL_ANALYTICS_PREFIX,
  REFERRAL_STEPS,
  referralInsights,
} from '../src/index.js';

/** 43 base64url characters — exactly what `randomBytes(32).toString('base64url')` is. */
const TOKEN = 'a'.repeat(43);

describe('the recommendation token shape', () => {
  it('admits exactly 43 base64url characters', () => {
    expect(looksLikeRecommendationToken(TOKEN)).toBe(true);
    expect(looksLikeRecommendationToken(`${TOKEN}a`)).toBe(false);
    expect(looksLikeRecommendationToken(TOKEN.slice(1))).toBe(false);
    expect(looksLikeRecommendationToken('a'.repeat(42) + '+')).toBe(false);
    expect(looksLikeRecommendationToken(null)).toBe(false);
    expect(looksLikeRecommendationToken(42)).toBe(false);
  });
});

describe('buildRecommendationLinks', () => {
  it('builds both surfaces of one destination', () => {
    expect(buildRecommendationLinks(TOKEN, 'jeiger', 'https://jeiger.app')).toEqual({
      url: `https://jeiger.app${RECOMMENDATION_PATH}?t=${TOKEN}`,
      // `jeiger://r?t=…`, not `jeiger:///r?t=…` — the path's leading slash
      // becomes the separator's own, which is what the mobile router expects.
      appUrl: `jeiger://r?t=${TOKEN}`,
    });
  });

  it('carries a trailing slash on the origin without doubling the path', () => {
    const links = buildRecommendationLinks(TOKEN, 'jeiger', 'https://jeiger.app/');
    expect(links.url).toBe(`https://jeiger.app${RECOMMENDATION_PATH}?t=${TOKEN}`);
  });

  it('refuses anything that is not a token we minted', () => {
    expect(() => buildRecommendationLinks('short', 'jeiger', 'https://jeiger.app')).toThrow(
      TypeError,
    );
    expect(() => buildRecommendationLinks('x"><script>', 'jeiger', 'https://jeiger.app')).toThrow(
      TypeError,
    );
  });

  it('refuses an origin that is not http(s), and a scheme that is not a scheme', () => {
    expect(() => buildRecommendationLinks(TOKEN, 'jeiger', 'javascript:alert(1)//')).toThrow(
      TypeError,
    );
    expect(() => buildRecommendationLinks(TOKEN, 'not a scheme', 'https://jeiger.app')).toThrow(
      TypeError,
    );
  });
});

describe('the link rules', () => {
  it('ships a working default, because both numbers are restrictions', () => {
    expect(ProfileRecommendationRulesSchema.parse(DEFAULT_PROFILE_RECOMMENDATION_RULES)).toEqual(
      DEFAULT_PROFILE_RECOMMENDATION_RULES,
    );
    expect(DEFAULT_PROFILE_RECOMMENDATION_RULES.expiryHours).toBeGreaterThan(0);
    expect(DEFAULT_PROFILE_RECOMMENDATION_RULES.maxLive).toBeGreaterThan(0);
  });

  it('is strict, so a key nobody catalogued cannot be stored', () => {
    expect(
      ProfileRecommendationRulesSchema.safeParse({
        ...DEFAULT_PROFILE_RECOMMENDATION_RULES,
        maxPerDay: 3,
      }).success,
    ).toBe(false);
  });

  it('expires a link at exactly `expiryHours` after it was minted', () => {
    const created = new Date('2026-09-24T10:00:00.000Z');
    expect(recommendationExpiresAt(created, { expiryHours: 168, maxLive: 25 }).toISOString()).toBe(
      '2026-10-01T10:00:00.000Z',
    );
    expect(recommendationExpiresAt(created, { expiryHours: 1, maxLive: 1 }).toISOString()).toBe(
      '2026-09-24T11:00:00.000Z',
    );
  });
});

describe('the refusal catalogues', () => {
  it('has one sentence per refusal and no sentence without one', () => {
    expect(Object.keys(RECOMMENDATION_LINK_MESSAGES).toSorted()).toEqual(
      [...RECOMMENDATION_LINK_REFUSALS].toSorted(),
    );
    expect(Object.keys(RECOMMENDATION_MINT_MESSAGES).toSorted()).toEqual(
      [...RECOMMENDATION_MINT_REFUSALS].toSorted(),
    );
  });

  it('says nothing about the subject in a refusal a stranger can reach', () => {
    // The whole point of `recommendation_not_found` covering a forged token, an
    // unknown one and a subject this viewer may not see: one sentence.
    expect(RECOMMENDATION_LINK_MESSAGES.recommendation_not_found).toBe('This link does not work.');
  });
});

describe('the referral steps', () => {
  it('is a closed set of acts somebody took', () => {
    expect([...REFERRAL_STEPS]).toEqual(['recommended', 'opened', 'accepted', 'revoked']);
    // There is no `expired` step: nothing happens at an expiry, and a figure
    // for it is arithmetic over the rows.
    expect(REFERRAL_STEPS).not.toContain('expired');
  });

  it('prefixes its analytics rows so P89 can find them', () => {
    expect(REFERRAL_ANALYTICS_PREFIX).toBe('referral.');
  });
});

describe('referralInsights', () => {
  it('answers a rate when something was recommended', () => {
    expect(referralInsights({ recommended: 10, opened: 8, accepted: 4, revoked: 1 }, 30)).toEqual({
      windowDays: 30,
      recommended: 10,
      opened: 8,
      accepted: 4,
      revoked: 1,
      acceptanceRate: 0.4,
    });
  });

  it('answers `null` — never zero — when nothing was recommended', () => {
    const insights = referralInsights({ recommended: 0, opened: 0, accepted: 0, revoked: 0 }, 30);
    expect(insights.acceptanceRate).toBeNull();
    expect(insights.acceptanceRate).not.toBe(0);
  });

  it('cannot report a rate above one, whatever the rows say', () => {
    expect(
      referralInsights({ recommended: 1, opened: 1, accepted: 3, revoked: 0 }, 7).acceptanceRate,
    ).toBe(1);
  });
});
