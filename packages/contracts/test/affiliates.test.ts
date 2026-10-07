/**
 * The partner registry and affiliate attribution's pure rules (TASK-106c ·
 * `MON-4`). The attribution rule is property-tested:
 *
 * - a click counts exactly from its instant up to, not including, its window's end;
 * - the decisive click is the latest covering one, whatever order the rows come in;
 * - a refusal never hands the purchase to an earlier click;
 * - a commission never exceeds the purchase.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AFFILIATE_CODE_ALPHABET,
  AFFILIATE_CODE_LENGTH,
  MAX_KEPT_AFFILIATE_CLICKS,
  AffiliateClickInputSchema,
  AffiliateCodeSchema,
  AffiliateLinkInputSchema,
  AffiliateLinkSchema,
  BusinessAffiliateSchema,
  FEE_STREAM_CATALOGUE,
  FEE_STREAMS,
  PARTNER_ACTIONS,
  PARTNER_CONTRACT_ACTIONS,
  PARTNER_CONTRACT_STATES,
  PARTNER_STATES,
  PartnerContractInputSchema,
  PartnerInputSchema,
  affiliateClaimAnswered,
  affiliateClickExpiresAt,
  affiliateCodeFromBytes,
  affiliateCommissionOf,
  affiliateLinkPath,
  affiliateLinkUrl,
  affiliateNetOf,
  affiliateTargetPath,
  affiliateVerdictOf,
  isSelfReferral,
  keepAffiliateClick,
  lastClickOf,
  normalizeAffiliateCode,
  parseKeptAffiliateClicks,
  serializeKeptAffiliateClicks,
  partnerContractInForce,
  partnerContractTransition,
  partnerActionNeedsReason,
  partnerTransition,
  payerAudiencesOf,
  touchWindowHolds,
  type AffiliateConversionSubject,
  type AffiliateFeeTerms,
  type AffiliatePartnerFacts,
  type AffiliateTouch,
} from '../src/index.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-10-01T12:00:00.000Z');
const PRODUCT = '00000000-0000-4000-8000-0000000000a1';
const OTHER_PRODUCT = '00000000-0000-4000-8000-0000000000a2';
const BUSINESS = '00000000-0000-4000-8000-0000000000b1';
const PARTNER_BUSINESS = '00000000-0000-4000-8000-0000000000b9';
const BUYER = '00000000-0000-4000-8000-0000000000c1';
const PARTNER_A = '00000000-0000-4000-8000-0000000000d1';
const PARTNER_B = '00000000-0000-4000-8000-0000000000d2';

function touch(overrides: Partial<AffiliateTouch> = {}): AffiliateTouch {
  const clickedAt = overrides.clickedAt ?? new Date(T0);
  return {
    clickId: '00000000-0000-4000-8000-000000000001',
    partnerId: PARTNER_A,
    targetKind: 'product',
    targetId: PRODUCT,
    clickedAt,
    expiresAt: overrides.expiresAt ?? new Date(clickedAt.getTime() + 30 * DAY),
    invalidReason: null,
    ...overrides,
  };
}

function subject(overrides: Partial<AffiliateConversionSubject> = {}): AffiliateConversionSubject {
  return {
    buyerUserId: BUYER,
    productId: PRODUCT,
    businessId: BUSINESS,
    occurredAt: new Date(T0 + DAY),
    ...overrides,
  };
}

const ACTIVE: AffiliatePartnerFacts = { state: 'active', businessId: null, userId: null };

function verdict(
  touches: readonly AffiliateTouch[],
  conv: AffiliateConversionSubject,
  partners: Record<string, AffiliatePartnerFacts> = { [PARTNER_A]: ACTIVE, [PARTNER_B]: ACTIVE },
  options: { scopes?: readonly string[]; minSeconds?: number } = {},
) {
  return affiliateVerdictOf({
    touches,
    subject: conv,
    partnerOf: (id) => partners[id],
    buyerBusinessScopes: options.scopes ?? [],
    minSecondsToConvert: options.minSeconds ?? 30,
  });
}

const uuidOf = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

describe('the cookie window', () => {
  it('is whole days from the click, and refuses anything else', () => {
    expect(affiliateClickExpiresAt(new Date(T0), 30).getTime()).toBe(T0 + 30 * DAY);
    expect(() => affiliateClickExpiresAt(new Date(T0), 0)).toThrow(RangeError);
    expect(() => affiliateClickExpiresAt(new Date(T0), 91)).toThrow(RangeError);
    expect(() => affiliateClickExpiresAt(new Date(T0), 1.5)).toThrow(RangeError);
  });

  it('holds from the click instant up to, not including, its end (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 90 }),
        fc.integer({ min: -5 * DAY, max: 100 * DAY }),
        (days, offset) => {
          const clickedAt = new Date(T0);
          const expiresAt = affiliateClickExpiresAt(clickedAt, days);
          const at = new Date(T0 + offset);
          expect(touchWindowHolds({ clickedAt, expiresAt }, at)).toBe(
            offset >= 0 && offset < days * DAY,
          );
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it('credits a purchase at the click instant and at the last millisecond, never at the end', () => {
    const t = touch();
    const end = t.expiresAt.getTime();
    expect(verdict([t], subject({ occurredAt: new Date(end - 1) })).kind).toBe('attributed');
    expect(verdict([t], subject({ occurredAt: new Date(end) })).kind).toBe('none');
    expect(verdict([t], subject({ occurredAt: new Date(T0 - 1) })).kind).toBe('none');
    // At the click instant the window holds — and the too-fast rule refuses it.
    expect(verdict([t], subject({ occurredAt: new Date(T0) }))).toMatchObject({
      kind: 'refused',
      reason: 'too_fast',
    });
    expect(
      verdict([t], subject({ occurredAt: new Date(T0) }), undefined, { minSeconds: 0 }).kind,
    ).toBe('attributed');
  });
});

describe('last click', () => {
  it('picks the latest covering click, whatever order the rows arrive in (property)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            offsetMinutes: fc.integer({ min: 0, max: 60 * 24 * 20 }),
            covers: fc.boolean(),
            invalid: fc.boolean(),
            partner: fc.constantFrom(PARTNER_A, PARTNER_B),
          }),
          { minLength: 1, maxLength: 12 },
        ),
        (specs) => {
          const touches = specs.map((spec, index) =>
            touch({
              clickId: uuidOf(index + 1),
              partnerId: spec.partner,
              targetId: spec.covers ? PRODUCT : OTHER_PRODUCT,
              clickedAt: new Date(T0 + spec.offsetMinutes * 60_000),
              invalidReason: spec.invalid ? 'velocity' : null,
            }),
          );
          const conv = subject({ occurredAt: new Date(T0 + 21 * DAY) });
          const eligible = touches.filter(
            (t) =>
              t.invalidReason === null &&
              t.targetId === PRODUCT &&
              touchWindowHolds(t, conv.occurredAt),
          );
          const expected = eligible.reduce<AffiliateTouch | null>(
            (best, t) =>
              best === null ||
              t.clickedAt.getTime() > best.clickedAt.getTime() ||
              (t.clickedAt.getTime() === best.clickedAt.getTime() && t.clickId > best.clickId)
                ? t
                : best,
            null,
          );
          expect(lastClickOf(touches, conv)).toBe(expected);
          expect(lastClickOf(touches.toReversed(), conv)).toBe(expected);
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it('a venue link covers anything the venue sells; a product link only its product', () => {
    const venue = touch({ targetKind: 'venue', targetId: BUSINESS });
    expect(lastClickOf([venue], subject({ productId: OTHER_PRODUCT }))).toBe(venue);
    expect(lastClickOf([venue], subject({ businessId: PARTNER_BUSINESS }))).toBeNull();
    expect(lastClickOf([touch()], subject({ productId: OTHER_PRODUCT }))).toBeNull();
    expect(lastClickOf([touch()], subject({ productId: null }))).toBeNull();
  });

  it('a refused last click is never handed to an earlier one (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 * 24 * 60 }),
        fc.constantFrom(
          'suspended',
          'pending',
          'terminated',
          'self',
          'fast',
        ) as fc.Arbitrary<string>,
        (gapMinutes, refusal) => {
          const earlier = touch({ clickId: uuidOf(1), partnerId: PARTNER_A });
          const laterAt = T0 + gapMinutes * 60_000;
          const later = touch({
            clickId: uuidOf(2),
            partnerId: PARTNER_B,
            clickedAt: new Date(laterAt),
          });
          const occurredAt = new Date(refusal === 'fast' ? laterAt + 5_000 : laterAt + DAY);
          const partners: Record<string, AffiliatePartnerFacts> = {
            [PARTNER_A]: ACTIVE,
            [PARTNER_B]:
              refusal === 'self'
                ? { state: 'active', businessId: null, userId: BUYER }
                : refusal === 'fast'
                  ? ACTIVE
                  : {
                      state: refusal as AffiliatePartnerFacts['state'],
                      businessId: null,
                      userId: null,
                    },
          };
          const result = verdict([earlier, later], subject({ occurredAt }), partners);
          expect(result.kind).toBe('refused');
          if (result.kind === 'refused') expect(result.touch).toBe(later);
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe('refusals', () => {
  it('asks partner, then self-referral, then speed — in that order', () => {
    const fast = subject({ occurredAt: new Date(T0 + 1_000) });
    const inactiveSelf = { state: 'suspended', businessId: null, userId: BUYER } as const;
    expect(verdict([touch()], fast, { [PARTNER_A]: inactiveSelf })).toMatchObject({
      reason: 'partner_inactive',
    });
    expect(
      verdict([touch()], fast, { [PARTNER_A]: { ...inactiveSelf, state: 'active' } }),
    ).toMatchObject({ reason: 'self_referral' });
    expect(verdict([touch()], fast)).toMatchObject({ reason: 'too_fast' });
    expect(verdict([touch()], subject(), {})).toMatchObject({ reason: 'partner_inactive' });
  });

  it('a self-referral is the partner’s account, its staff, or its own sale', () => {
    const business = { businessId: PARTNER_BUSINESS, userId: null };
    expect(
      isSelfReferral(
        { businessId: null, userId: BUYER },
        { userId: BUYER, businessScopes: [] },
        BUSINESS,
      ),
    ).toBe(true);
    expect(
      isSelfReferral(business, { userId: BUYER, businessScopes: [PARTNER_BUSINESS] }, BUSINESS),
    ).toBe(true);
    expect(isSelfReferral(business, { userId: BUYER, businessScopes: [] }, PARTNER_BUSINESS)).toBe(
      true,
    );
    expect(isSelfReferral(business, { userId: BUYER, businessScopes: [BUSINESS] }, BUSINESS)).toBe(
      false,
    );
    expect(
      isSelfReferral(
        { businessId: null, userId: null },
        { userId: BUYER, businessScopes: [] },
        BUSINESS,
      ),
    ).toBe(false);
  });

  it('respects the configured threshold exactly', () => {
    const at = (ms: number) => subject({ occurredAt: new Date(T0 + ms) });
    expect(verdict([touch()], at(29_999)).kind).toBe('refused');
    expect(verdict([touch()], at(30_000)).kind).toBe('attributed');
  });
});

const pct = (bps: number, extra: Partial<AffiliateFeeTerms> = {}): AffiliateFeeTerms => ({
  feeScheduleId: '00000000-0000-4000-8000-0000000000f1',
  feeType: 'pct',
  value: bps,
  tiers: null,
  min: null,
  max: null,
  currency: 'USD',
  ...extra,
});

describe('the commission', () => {
  it('applies the row and is never more than the purchase (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.option(fc.integer({ min: 0, max: 50_000 }), { nil: null }),
        (bps, amount, min) => {
          const commission = affiliateCommissionOf(pct(bps, { min }), amount);
          expect(Number.isInteger(commission)).toBe(true);
          expect(commission).toBeGreaterThanOrEqual(0);
          expect(commission).toBeLessThanOrEqual(amount);
        },
      ),
      { numRuns: 2_000 },
    );
    expect(affiliateCommissionOf(pct(500), 10_000)).toBe(500);
    expect(affiliateCommissionOf(null, 10_000)).toBe(0);
    expect(affiliateCommissionOf({ ...pct(0), feeType: 'fixed', value: 5_000 }, 1_000)).toBe(1_000);
  });

  it('nets accruals against reversals', () => {
    expect(
      affiliateNetOf([
        { kind: 'accrual', amountMinor: 500 },
        { kind: 'reversal', amountMinor: 500 },
      ]),
    ).toBe(0);
    expect(affiliateNetOf([{ kind: 'accrual', amountMinor: 120 }])).toBe(120);
  });

  it('is a `MON-4` stream nobody’s plan pays', () => {
    expect(FEE_STREAMS).toContain('affiliate_commission');
    expect(FEE_STREAM_CATALOGUE.affiliate_commission).toEqual({
      wave: 'later',
      named: 'partnerships/affiliates',
    });
    expect(payerAudiencesOf('affiliate_commission')).toEqual([]);
  });
});

describe('tracking codes', () => {
  it('draws only from the alphabet, at full length, or asks for more bytes (property)', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 40 }), (bytes) => {
        const code = affiliateCodeFromBytes(bytes);
        const usable = [...bytes].filter((b) => b < 240).length;
        if (usable < AFFILIATE_CODE_LENGTH) {
          expect(code).toBeNull();
        } else {
          expect(code).not.toBeNull();
          expect(AffiliateCodeSchema.safeParse(code).success).toBe(true);
        }
      }),
      { numRuns: 2_000 },
    );
    expect(AFFILIATE_CODE_ALPHABET).not.toMatch(/[01ILOU]/u);
  });

  it('normalises what somebody typed, and refuses what cannot be a code', () => {
    expect(normalizeAffiliateCode('abcd-efgh 23')).toBe('ABCDEFGH23');
    expect(normalizeAffiliateCode('ABCDEFGH2O')).toBeNull();
    expect(normalizeAffiliateCode('SHORT')).toBeNull();
  });
});

describe('machines', () => {
  it('a partner: pending → active ⇄ suspended, terminated from anywhere live, never back', () => {
    const table = Object.fromEntries(
      PARTNER_STATES.map((from) => [
        from,
        Object.fromEntries(
          PARTNER_ACTIONS.map((action) => [action, partnerTransition(from, action)]),
        ),
      ]),
    );
    expect(table).toEqual({
      pending: { activate: 'active', suspend: null, reinstate: null, terminate: 'terminated' },
      active: { activate: null, suspend: 'suspended', reinstate: null, terminate: 'terminated' },
      suspended: { activate: null, suspend: null, reinstate: 'active', terminate: 'terminated' },
      terminated: { activate: null, suspend: null, reinstate: null, terminate: null },
    });
  });

  it('suspending and terminating need a reason; activating and reinstating do not', () => {
    expect(
      Object.fromEntries(
        PARTNER_ACTIONS.map((action) => [action, partnerActionNeedsReason(action)]),
      ),
    ).toEqual({ activate: false, suspend: true, reinstate: false, terminate: true });
  });

  it('a contract: draft → active → ended', () => {
    const table = Object.fromEntries(
      PARTNER_CONTRACT_STATES.map((from) => [
        from,
        Object.fromEntries(
          PARTNER_CONTRACT_ACTIONS.map((action) => [
            action,
            partnerContractTransition(from, action),
          ]),
        ),
      ]),
    );
    expect(table).toEqual({
      draft: { activate: 'active', end: 'ended' },
      active: { activate: null, end: 'ended' },
      ended: { activate: null, end: null },
    });
  });

  it('a contract governs new clicks only while active and inside its dates', () => {
    const contract = {
      state: 'active' as const,
      startsAt: new Date(T0),
      endsAt: new Date(T0 + 10 * DAY),
    };
    expect(partnerContractInForce(contract, new Date(T0 - 1))).toBe(false);
    expect(partnerContractInForce(contract, new Date(T0))).toBe(true);
    expect(partnerContractInForce(contract, new Date(T0 + 10 * DAY - 1))).toBe(true);
    expect(partnerContractInForce(contract, new Date(T0 + 10 * DAY))).toBe(false);
    expect(partnerContractInForce({ ...contract, endsAt: null }, new Date(T0 + 999 * DAY))).toBe(
      true,
    );
    expect(partnerContractInForce({ ...contract, state: 'ended' }, new Date(T0 + DAY))).toBe(false);
  });
});

describe('inputs', () => {
  it('a partner and a contract are strict, and a contract ends after it starts', () => {
    const partner = {
      kind: 'affiliate',
      name: 'Guide Co',
      country: 'US',
      businessId: null,
      userId: null,
      website: 'https://guide.example',
      notes: null,
    };
    expect(PartnerInputSchema.safeParse(partner).success).toBe(true);
    expect(
      PartnerInputSchema.safeParse({ ...partner, website: 'http://guide.example' }).success,
    ).toBe(false);
    expect(PartnerInputSchema.safeParse({ ...partner, rate: 5 }).success).toBe(false);

    const contract = {
      startsAt: '2026-10-01T00:00:00Z',
      endsAt: null,
      cookieWindowDays: 30,
      attributionModel: 'last_click',
      terms: null,
    };
    expect(PartnerContractInputSchema.safeParse(contract).success).toBe(true);
    expect(
      PartnerContractInputSchema.safeParse({ ...contract, cookieWindowDays: 91 }).success,
    ).toBe(false);
    expect(
      PartnerContractInputSchema.safeParse({ ...contract, endsAt: '2026-10-01T00:00:00Z' }).success,
    ).toBe(false);
  });

  it('a link and a click carry nothing else', () => {
    expect(
      AffiliateLinkInputSchema.safeParse({ targetKind: 'venue', targetId: BUSINESS, label: null })
        .success,
    ).toBe(true);
    expect(
      AffiliateLinkInputSchema.safeParse({ targetKind: 'event', targetId: BUSINESS, label: null })
        .success,
    ).toBe(false);
    expect(
      AffiliateClickInputSchema.safeParse({ code: 'ABCDEFGH23', surface: 'web' }).success,
    ).toBe(true);
    expect(
      AffiliateClickInputSchema.safeParse({ code: 'ABCDEFGH23', surface: 'web', userId: BUYER })
        .success,
    ).toBe(false);
  });

  it('a business never reads the administrators’ notes', () => {
    const partner = {
      id: PARTNER_A,
      kind: 'affiliate',
      name: 'Guide Co',
      country: 'US',
      businessId: BUSINESS,
      userId: null,
      website: null,
      state: 'active',
      stateReason: null,
      orderingProvider: null,
      contract: null,
      createdAt: '2026-10-01T00:00:00.000Z',
      updatedAt: '2026-10-01T00:00:00.000Z',
    };
    expect(BusinessAffiliateSchema.safeParse({ partner }).success).toBe(true);
    expect(BusinessAffiliateSchema.safeParse({ partner: { ...partner, notes: 'x' } }).success).toBe(
      false,
    );
  });
});

describe('the shared link (TASK-106p)', () => {
  const CODE = 'ABCDEFGHJK';
  const ID = '0b6c0000-0000-4000-8000-000000000001';

  it('is /a/<code> on the consumer origin, built from a minted code only', () => {
    expect(affiliateLinkPath(CODE)).toBe('/a/ABCDEFGHJK');
    expect(affiliateLinkUrl('https://jeiger.app', CODE)).toBe('https://jeiger.app/a/ABCDEFGHJK');
    expect(affiliateLinkUrl('https://jeiger.app/', CODE)).toBe('https://jeiger.app/a/ABCDEFGHJK');
    expect(affiliateLinkUrl('http://127.0.0.1:3000', CODE)).toBe(
      'http://127.0.0.1:3000/a/ABCDEFGHJK',
    );
    for (const bad of ['abcdefghjk', '../admin', 'ABCDEFGHJ', 'ABCDEFGHJ0', '']) {
      expect(() => affiliateLinkPath(bad)).toThrow(TypeError);
    }
    expect(() => affiliateLinkUrl('ftp://jeiger.app', CODE)).toThrow(TypeError);
  });

  it('lands a product on /products/:id and a venue on /businesses/:id', () => {
    expect(affiliateTargetPath({ targetKind: 'product', targetId: ID })).toBe(`/products/${ID}`);
    expect(affiliateTargetPath({ targetKind: 'venue', targetId: ID })).toBe(`/businesses/${ID}`);
    expect(() => affiliateTargetPath({ targetKind: 'venue', targetId: '../x' })).toThrow(TypeError);
  });

  it('a link on the wire carries its url', () => {
    const link = {
      id: ID,
      partnerId: ID,
      code: CODE,
      targetKind: 'product',
      targetId: ID,
      businessId: ID,
      label: null,
      url: affiliateLinkUrl('https://jeiger.app', CODE),
      createdAt: '2026-10-05T10:00:00.000Z',
      disabledAt: null,
    };
    expect(AffiliateLinkSchema.safeParse(link).success).toBe(true);
    const { url: _url, ...withoutUrl } = link;
    expect(AffiliateLinkSchema.safeParse(withoutUrl).success).toBe(false);
  });
});

const KEPT_CLICK = (n: number): string => `0b6c0000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('the kept clicks (the web cookie, the phone secure store)', () => {
  const NOW = Date.parse('2026-10-05T12:00:00.000Z');

  it('round-trips, newest last, whole seconds', () => {
    const kept = keepAffiliateClick(
      keepAffiliateClick([], { clickId: KEPT_CLICK(1), expiresAt: NOW + DAY + 456 }, NOW),
      { clickId: KEPT_CLICK(2), expiresAt: NOW + 2 * DAY },
      NOW,
    );
    expect(parseKeptAffiliateClicks(serializeKeptAffiliateClicks(kept), NOW)).toEqual([
      { clickId: KEPT_CLICK(1), expiresAt: NOW + DAY },
      { clickId: KEPT_CLICK(2), expiresAt: NOW + 2 * DAY },
    ]);
  });

  it('moves a click followed again to the end rather than keeping it twice', () => {
    let kept = keepAffiliateClick([], { clickId: KEPT_CLICK(1), expiresAt: NOW + DAY }, NOW);
    kept = keepAffiliateClick(kept, { clickId: KEPT_CLICK(2), expiresAt: NOW + DAY }, NOW);
    kept = keepAffiliateClick(kept, { clickId: KEPT_CLICK(1), expiresAt: NOW + 3 * DAY }, NOW);
    expect(kept.map((click) => click.clickId)).toEqual([KEPT_CLICK(2), KEPT_CLICK(1)]);
  });

  it('drops closed windows, unparseable instants and the oldest past the cap', () => {
    let kept = keepAffiliateClick([], { clickId: KEPT_CLICK(0), expiresAt: NOW + 1_000 }, NOW);
    for (let n = 1; n <= MAX_KEPT_AFFILIATE_CLICKS; n += 1) {
      kept = keepAffiliateClick(kept, { clickId: KEPT_CLICK(n), expiresAt: NOW + DAY }, NOW);
    }
    expect(kept).toHaveLength(MAX_KEPT_AFFILIATE_CLICKS);
    expect(kept[0]?.clickId).toBe(KEPT_CLICK(1));
    expect(parseKeptAffiliateClicks(serializeKeptAffiliateClicks(kept), NOW + 2 * DAY)).toEqual([]);
    expect(keepAffiliateClick([], { clickId: KEPT_CLICK(1), expiresAt: NOW }, NOW)).toEqual([]);
    // `Date.parse` of a bad answer is NaN, which no comparison passes.
    expect(keepAffiliateClick([], { clickId: KEPT_CLICK(1), expiresAt: Number.NaN }, NOW)).toEqual(
      [],
    );
    expect(keepAffiliateClick([], { clickId: 'not-a-click', expiresAt: NOW + DAY }, NOW)).toEqual(
      [],
    );
  });

  it('reads nothing it cannot read', () => {
    for (const value of [
      undefined,
      null,
      '',
      'garbage',
      `${KEPT_CLICK(1)}`,
      `not-a-uuid-at-all-not-a-uuid-at-all.9999999999`,
      `${KEPT_CLICK(1)}.abc`,
      'x'.repeat(2_001),
    ]) {
      expect(parseKeptAffiliateClicks(value, NOW), String(value)).toEqual([]);
    }
    const good = `${KEPT_CLICK(1)}.${(NOW + DAY) / 1_000}`;
    expect(parseKeptAffiliateClicks(`junk,${good},${good}`, NOW)).toHaveLength(1);
  });

  it('never keeps more than the cap, a closed window or one id twice, whatever is followed', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.integer({ min: 0, max: 14 }), fc.integer({ min: -DAY, max: 90 * DAY })),
        ),
        (follows) => {
          let kept: ReturnType<typeof keepAffiliateClick> = [];
          for (const [n, offset] of follows) {
            kept = keepAffiliateClick(
              kept,
              { clickId: KEPT_CLICK(n), expiresAt: NOW + offset },
              NOW,
            );
          }
          const ids = kept.map((click) => click.clickId);
          expect(kept.length).toBeLessThanOrEqual(MAX_KEPT_AFFILIATE_CLICKS);
          expect(new Set(ids).size).toBe(ids.length);
          expect(kept.every((click) => click.expiresAt > NOW)).toBe(true);
          expect(parseKeptAffiliateClicks(serializeKeptAffiliateClicks(kept), NOW)).toEqual(kept);
        },
      ),
    );
  });

  it('drops a claim the API answered and keeps one it could not be asked about', () => {
    for (const status of [200, 204, 400, 401, 403, 404, 409, 410, 429]) {
      expect(affiliateClaimAnswered(status), String(status)).toBe(true);
    }
    for (const status of [null, 500, 502, 503, 504]) {
      expect(affiliateClaimAnswered(status), String(status)).toBe(false);
    }
  });
});
