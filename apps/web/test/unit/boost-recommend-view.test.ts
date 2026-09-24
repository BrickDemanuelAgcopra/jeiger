/**
 * What the two P87e surfaces decide on their own (`EVT-10`, `PROF-6`).
 *
 * Almost every rule these screens apply is in `@jeiger/contracts`, because
 * `apps/mobile` applies the same ones — which leaves a small, specific set of
 * decisions that belong to this app and are worth holding still:
 *
 * - **which refusals it has worded**, and therefore which ones keep the API's
 *   own sentence (`too_many_boosts` carries a number this app cannot read);
 * - **what a sent link's row says**, which is derived from three columns and a
 *   clock rather than stored;
 * - **when Revoke is drawn**, which restates the owner's SQL predicate.
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ORGANIZER_BOOST_REFUSALS,
  RECOMMENDATION_PATH,
  type ProfileRecommendation,
} from '@jeiger/contracts';

import { BOOST_REFUSALS, boostHref } from '@/lib/boost-view';
import {
  RECOMMENDATION_LANDING_PATH,
  RECOMMEND_REFUSALS,
  recommendationRevocable,
  recommendationStateOf,
} from '@/lib/recommendation-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

describe('the Boost screen’s own decisions', () => {
  it('links to the organizer console for an event', () => {
    expect(boostHref('11111111-1111-4111-8111-111111111111')).toBe(
      '/events/11111111-1111-4111-8111-111111111111/boost',
    );
  });

  it('words every `can()` step, so a gated refusal is never a raw code', () => {
    for (const step of ['flag', 'geo', 'mode', 'plan', 'role', 'quota']) {
      expect(isKnownRefusal(BOOST_REFUSALS, step)).toBe(true);
    }
  });

  it('leaves `too_many_boosts` to the API, because the API knows the number', () => {
    /*
     * `ads.organizer_boosts_max` is a region-scoped config row nothing in this
     * app can read, and the API's own sentence is "You can have 3 boosts
     * running or waiting at once". A wording here could only say "too many",
     * which is the same refusal with the useful part removed.
     */
    expect(ORGANIZER_BOOST_REFUSALS).toContain('too_many_boosts');
    expect(isKnownRefusal(BOOST_REFUSALS, 'too_many_boosts')).toBe(false);
    expect(isKnownRefusal(BOOST_REFUSALS, 'not_payable')).toBe(false);
    expect(isKnownRefusal(BOOST_REFUSALS, 'unconfigured')).toBe(false);
  });

  it('words a 503, because a 5xx reaches a client with no reason at all', () => {
    /*
     * `AllExceptionsFilter` strips a 5xx of its message and its `details` on
     * purpose, so `not_payable` and `unconfigured` arrive as
     * `{"code":"service_unavailable","message":"An unexpected error
     * occurred."}` — found by buying a boost against a live `api-core`
     * (PRD §12 q680). Wording the status is the honest thing a surface can do
     * for somebody who has just pressed Pay.
     */
    expect(isKnownRefusal(BOOST_REFUSALS, 'service_unavailable')).toBe(true);
  });

  it('words the rest of the catalogue, and nothing outside it', () => {
    const unworded = new Set(['too_many_boosts', 'not_payable', 'unconfigured']);
    for (const code of ORGANIZER_BOOST_REFUSALS) {
      expect(isKnownRefusal(BOOST_REFUSALS, code)).toBe(!unworded.has(code));
    }
    // A code this app has never heard of keeps the API's own message.
    expect(isKnownRefusal(BOOST_REFUSALS, 'something_new')).toBe(false);
    expect(isKnownRefusal(BOOST_REFUSALS, undefined)).toBe(false);
  });
});

describe('a recommendation link, as its sender’s list shows it', () => {
  const link = (over: Partial<ProfileRecommendation>): ProfileRecommendation => ({
    id: '22222222-2222-4222-8222-222222222222',
    subjectUserId: '33333333-3333-4333-8333-333333333333',
    subjectDisplayName: 'Ada',
    createdAt: '2026-09-01T00:00:00.000Z',
    expiresAt: '2026-09-08T00:00:00.000Z',
    openedAt: null,
    acceptedAt: null,
    revokedAt: null,
    ...over,
  });
  const before = new Date('2026-09-02T00:00:00.000Z');
  const after = new Date('2026-09-09T00:00:00.000Z');

  it('is “sent” until somebody reads it, and “opened” after', () => {
    expect(recommendationStateOf(link({}), before)).toBe('sent');
    expect(recommendationStateOf(link({ openedAt: '2026-09-02T00:00:00.000Z' }), before)).toBe(
      'opened',
    );
  });

  it('is “expired” once the clock passes, without a column saying so', () => {
    expect(recommendationStateOf(link({}), after)).toBe('expired');
  });

  it('stays “accepted” after its expiry, because that is what happened to it', () => {
    // The row's order of finality: what happened beats what would have
    // happened. A link somebody answered did not then expire.
    const answered = link({ acceptedAt: '2026-09-03T00:00:00.000Z' });
    expect(recommendationStateOf(answered, before)).toBe('accepted');
    expect(recommendationStateOf(answered, after)).toBe('accepted');
  });

  it('stays “turned off” after its expiry too', () => {
    const off = link({ revokedAt: '2026-09-03T00:00:00.000Z' });
    expect(recommendationStateOf(off, after)).toBe('revoked');
  });

  it('offers Revoke exactly where the store’s predicate matches', () => {
    /*
     * `accepted_at IS NULL AND revoked_at IS NULL` — and deliberately **not**
     * an expiry check, because the API accepts one and because withdrawing is
     * about the sender's intent rather than about whether the link works.
     */
    expect(recommendationRevocable(link({}))).toBe(true);
    expect(recommendationRevocable(link({ openedAt: '2026-09-02T00:00:00.000Z' }))).toBe(true);
    // Expired but never answered: still revocable.
    expect(recommendationRevocable(link({ expiresAt: '2026-09-01T00:00:00.000Z' }))).toBe(true);
    expect(recommendationRevocable(link({ acceptedAt: '2026-09-03T00:00:00.000Z' }))).toBe(false);
    expect(recommendationRevocable(link({ revokedAt: '2026-09-03T00:00:00.000Z' }))).toBe(false);
  });
});

describe('the recommend control’s refusals', () => {
  it('words the subject’s own switch rather than hiding it', () => {
    // `sharing_off` is the one refusal here about somebody other than the
    // person asking, and it is answered plainly: the sharer can already see
    // the profile, so a 404 would teach them nothing (ADR-109 §5).
    expect(isKnownRefusal(RECOMMEND_REFUSALS, 'sharing_off')).toBe(true);
    expect(isKnownRefusal(RECOMMEND_REFUSALS, 'too_many_live')).toBe(true);
  });

  it('lands a link on the path the contracts build, and a page exists there', () => {
    /*
     * `buildRecommendationLinks` builds every mailed URL from
     * `RECOMMENDATION_PATH`. A second spelling in this app would be a link
     * that pointed nowhere and said nothing — which is exactly what PRD §12
     * q541 found in sixty-eight seeded notification rows. So the constant is
     * the contracts' own, and the route file is checked to exist.
     */
    expect(RECOMMENDATION_LANDING_PATH).toBe(RECOMMENDATION_PATH);
    const page = resolve(
      import.meta.dirname,
      '../../src/app/(consumer)',
      RECOMMENDATION_PATH.slice(1),
      'page.tsx',
    );
    expect(existsSync(page), `no page at ${RECOMMENDATION_PATH}`).toBe(true);
  });
});
