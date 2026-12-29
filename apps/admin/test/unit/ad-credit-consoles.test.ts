/**
 * Advertising ▸ Advertisers ▸ one advertiser — the credit console's pure
 * vocabulary (TASK-320 · `ADS-4`), held to the contracts catalogue in both
 * directions so a new kind or source cannot ship as a bare key.
 */

import { AD_CREDIT_KINDS, AD_CREDIT_SOURCES, AD_REVIEW_REASONS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  AD_CONSOLES,
  AD_CREDIT_KIND_LABELS,
  AD_CREDIT_OUTCOMES,
  AD_CREDIT_SOURCE_LABELS,
  AD_REVIEW_REASON_LABELS,
  adCreditOutcomeOf,
  advertiserPath,
  campaignReportRange,
  voidableGrantIds,
} from '@/lib/ad-consoles';

const GRANT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('the credit console', () => {
  it('words every kind and every source, and nothing else', () => {
    expect(Object.keys(AD_CREDIT_KIND_LABELS).toSorted()).toEqual([...AD_CREDIT_KINDS].toSorted());
    expect(Object.keys(AD_CREDIT_SOURCE_LABELS).toSorted()).toEqual(
      [...AD_CREDIT_SOURCES].toSorted(),
    );
    for (const label of [
      ...Object.values(AD_CREDIT_KIND_LABELS),
      ...Object.values(AD_CREDIT_SOURCE_LABELS),
    ]) {
      expect(label.length).toBeGreaterThan(3);
    }
  });

  it('reads an outcome back through its closed list only', () => {
    for (const key of Object.keys(AD_CREDIT_OUTCOMES)) {
      expect(adCreditOutcomeOf(key)).toBe(
        AD_CREDIT_OUTCOMES[key as keyof typeof AD_CREDIT_OUTCOMES],
      );
    }
    expect(adCreditOutcomeOf(undefined)).toBeUndefined();
    expect(adCreditOutcomeOf('toString')).toBeUndefined();
    expect(adCreditOutcomeOf('<script>')).toBeUndefined();
  });

  it('puts an advertiser’s page under Advertisers', () => {
    expect(advertiserPath(GRANT)).toBe(`/advertising/advertisers/${GRANT}`);
  });

  it('explains the retry schedule beside the billing run it belongs to', () => {
    expect(AD_CONSOLES.auction.keys).toContain('ads.card_retry_days');
    expect(AD_CONSOLES.auction.keys).toContain('ads.auction_pricing');
  });
});

describe('which grants may be taken back', () => {
  const entry = (
    id: string,
    kind: 'grant' | 'apply' | 'void',
    currency: string,
    grantId: string | null = null,
  ) => ({ id, kind, currency, grantId });

  it('offers a grant nobody voided while its currency holds a balance', () => {
    const offered = voidableGrantIds({
      balances: [{ currency: 'GBP', balanceMinor: 200 }],
      entries: [entry(GRANT, 'grant', 'GBP'), entry('a', 'apply', 'GBP')],
    });
    expect([...offered]).toEqual([GRANT]);
  });

  it('offers nothing once the balance is spent, or the grant was voided', () => {
    expect(
      voidableGrantIds({
        balances: [{ currency: 'GBP', balanceMinor: 0 }],
        entries: [entry(GRANT, 'grant', 'GBP')],
      }).size,
    ).toBe(0);
    const voided = voidableGrantIds({
      balances: [{ currency: 'GBP', balanceMinor: 300 }],
      entries: [
        entry(GRANT, 'grant', 'GBP'),
        entry('v', 'void', 'GBP', GRANT),
        entry(OTHER, 'grant', 'GBP'),
      ],
    });
    expect([...voided]).toEqual([OTHER]);
  });

  it('keeps currencies apart, and never offers an entry that is not a grant', () => {
    const offered = voidableGrantIds({
      balances: [
        { currency: 'GBP', balanceMinor: 0 },
        { currency: 'USD', balanceMinor: 50 },
      ],
      entries: [
        entry(GRANT, 'grant', 'GBP'),
        entry(OTHER, 'grant', 'USD'),
        entry('a', 'apply', 'USD'),
      ],
    });
    expect([...offered]).toEqual([OTHER]);
  });
});

describe('the window a campaign’s report is read for (TASK-320)', () => {
  it('is whole UTC days ending today, in the shape the route takes', () => {
    expect(campaignReportRange(new Date('2026-12-29T23:59:59Z'))).toEqual({
      from: '2026-11-30',
      to: '2026-12-29',
    });
    // Across a month and a year boundary, and for one day.
    expect(campaignReportRange(new Date('2027-01-02T00:00:00Z'), 7)).toEqual({
      from: '2026-12-27',
      to: '2027-01-02',
    });
    expect(campaignReportRange(new Date('2026-03-01T12:00:00Z'), 1)).toEqual({
      from: '2026-03-01',
      to: '2026-03-01',
    });
  });
});

describe('the rule a rejection names (TASK-319)', () => {
  it('words every reason the reviewer may pick, and nothing else', () => {
    expect(Object.keys(AD_REVIEW_REASON_LABELS).toSorted()).toEqual(
      [...AD_REVIEW_REASONS].toSorted(),
    );
    expect(new Set(Object.values(AD_REVIEW_REASON_LABELS)).size).toBe(AD_REVIEW_REASONS.length);
  });

  it('explains the restricted categories beside the review setting', () => {
    expect(AD_CONSOLES.campaigns.keys).toContain('ads.restricted_category_ids');
  });
});
