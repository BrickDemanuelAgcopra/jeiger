/**
 * Monetization ▸ Revenue Streams, ▸ Dynamic Pricing and Subscriptions ▸
 * Lifetime Plans — the decisions a test can hold still (TASK-092e; ADR-121–125).
 *
 * 1. **the nodes** are built and ask the read permission their routes ask;
 *    the section's other children name the tasks whose features they are;
 * 2. **every form is the API's body**, parsed by the API's schema, with
 *    instants read as UTC and refused unless exactly `YYYY-MM-DDTHH:MM`;
 * 3. **a control is drawn exactly where the service accepts it** — a price row
 *    swept against `PriceBookService`'s two rules, a test against
 *    `PRICE_TEST_TRANSITIONS`;
 * 4. **an unmeasured coverage is a dash**, and a measured one never rounds up
 *    to complete;
 * 5. **a query value is checked**, never trusted.
 */

import { describe, expect, it } from 'vitest';
import {
  FEE_STREAMS,
  FEE_STREAM_CATALOGUE,
  PRICE_TEST_STATUSES,
  PRICE_TEST_TRANSITIONS,
  PlanSchema,
  type Plan,
} from '@jeiger/contracts';

import {
  DYNAMIC_PRICING_PATH,
  LIFETIME_PLANS_PATH,
  MONETIZATION_OUTCOMES,
  PRICE_ROW_STATES,
  REVENUE_STREAMS_PATH,
  coverageText,
  dynamicPricingHref,
  financeWindowOf,
  lifetimePlansOf,
  monetizationOutcomeOf,
  priceRowControls,
  priceRowStateAt,
  priceTestMoves,
  quoteQueryOf,
  readFeeRowForm,
  readPriceEndForm,
  readPriceRowForm,
  readPriceTestForm,
  readVariantLines,
  revenueKeyLabel,
  streamWaveLabel,
  utcInputValue,
  utcInstantOf,
} from '../../src/lib/monetization-consoles';
import { navNodeAt, navSectionOf } from '../../src/lib/nav';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.append(name, value);
  return data;
}

const NOW = new Date('2026-09-26T12:00:00.000Z');
const PLAN_ID = '11111111-1111-4111-8111-111111111111';
const TEST_ID = '22222222-2222-4222-8222-222222222222';

describe('the nodes', () => {
  it('builds Revenue Streams and Dynamic Pricing on the permission their reads ask', () => {
    for (const path of [REVENUE_STREAMS_PATH, DYNAMIC_PRICING_PATH]) {
      const node = navNodeAt(path);
      expect(node?.built, path).toBe(true);
      expect(node?.task).toBe('TASK-092e');
      expect(node?.permission).toBe('permission.plan.read');
      expect(navSectionOf(path)?.label).toBe('Monetization');
    }
  });

  it('builds Lifetime Plans under Subscriptions, on the plan builder’s read', () => {
    const node = navNodeAt(LIFETIME_PLANS_PATH);
    expect(node?.built).toBe(true);
    expect(node?.task).toBe('TASK-092e');
    expect(node?.permission).toBe('permission.plan.read');
  });

  it('leaves no Monetization child claiming TASK-092e without a page', () => {
    const section = navSectionOf(REVENUE_STREAMS_PATH);
    const claiming = section?.children.filter((child) => child.task === 'TASK-092e') ?? [];
    expect(claiming.map((child) => child.label)).toEqual(['Revenue Streams', 'Dynamic Pricing']);
  });
});

describe('the outcomes', () => {
  it('reads only a key of the closed list', () => {
    for (const key of Object.keys(MONETIZATION_OUTCOMES)) {
      expect(monetizationOutcomeOf(key)).toBe(key);
    }
    expect(monetizationOutcomeOf('<script>')).toBeUndefined();
    expect(monetizationOutcomeOf('toString')).toBeUndefined();
    expect(monetizationOutcomeOf(['price_ended'])).toBeUndefined();
  });

  it('builds a Dynamic Pricing link for a plan', () => {
    expect(dynamicPricingHref(PLAN_ID, 'price_scheduled')).toBe(
      `${DYNAMIC_PRICING_PATH}?planId=${PLAN_ID}&done=price_scheduled`,
    );
  });
});

describe('financeWindowOf', () => {
  it('defaults to the last 30 UTC days ending today, with an exclusive upper bound', () => {
    const window = financeWindowOf(undefined, undefined, NOW);
    expect(window).toEqual({
      from: '2026-08-28',
      to: '2026-09-26',
      fromIso: '2026-08-28T00:00:00.000Z',
      toIso: '2026-09-27T00:00:00.000Z',
      adjusted: false,
    });
  });

  it('takes an inclusive pair of days', () => {
    const window = financeWindowOf('2026-01-01', '2026-01-31', NOW);
    expect(window.fromIso).toBe('2026-01-01T00:00:00.000Z');
    expect(window.toIso).toBe('2026-02-01T00:00:00.000Z');
    expect(window.adjusted).toBe(false);
  });

  it('falls back, and says so, on a reversed, impossible or malformed window', () => {
    for (const [from, to] of [
      ['2026-02-01', '2026-01-01'],
      ['2026-02-31', '2026-03-01'],
      ['2026-1-1', '2026-01-31'],
      ['2026-01-01', 'yesterday'],
    ]) {
      const window = financeWindowOf(from, to, NOW);
      expect(window.to, `${from}..${to}`).toBe('2026-09-26');
      expect(window.adjusted).toBe(true);
    }
  });
});

describe('coverageText', () => {
  it('draws an empty window as a dash, never a percentage', () => {
    expect(coverageText(null)).toBe('—');
  });

  it('never rounds a gap up to complete', () => {
    expect(coverageText(1)).toBe('100.0%');
    expect(coverageText(0.99_96)).toBe('99.9%');
    expect(coverageText(0)).toBe('0.0%');
    expect(coverageText(0.133)).toBe('13.3%');
  });
});

describe('labels', () => {
  it('names the partner sentinel the API uses for a row with no partner', () => {
    expect(revenueKeyLabel('none')).toBe('No partner');
    expect(revenueKeyLabel('unattributed')).toBe('Unattributed');
    expect(revenueKeyLabel('GB')).toBe('GB');
  });

  it('labels every stream by the wave its catalogue entry states', () => {
    for (const stream of FEE_STREAMS) {
      const wave = FEE_STREAM_CATALOGUE[stream].wave;
      const label = streamWaveLabel(stream);
      if (wave === 'launch') expect(label).toMatch(/^MON-2/u);
      else if (wave === 'second_wave') expect(label).toMatch(/^MON-3/u);
      else expect(label).toBe('Named by no requirement');
    }
  });
});

describe('UTC instants', () => {
  it('reads exactly YYYY-MM-DDTHH:MM, as UTC', () => {
    expect(utcInstantOf('2026-10-01T09:30')).toBe('2026-10-01T09:30:00.000Z');
    expect(utcInstantOf('')).toBeUndefined();
    expect(utcInstantOf(null)).toBeUndefined();
    // `Date` would accept each of these (P90c).
    expect(utcInstantOf('not a date:00Z')).toBeNull();
    expect(utcInstantOf('2026-10-01')).toBeNull();
    expect(utcInstantOf('2026-02-30T10:00')).toBeNull();
    expect(utcInstantOf('2026-10-01T09:30:00')).toBeNull();
  });

  it('round-trips with the input value it prints', () => {
    expect(utcInstantOf(utcInputValue(NOW))).toBe('2026-09-26T12:00:00.000Z');
  });
});

describe('readPriceRowForm', () => {
  it('reads a country price with an intro offer as the API’s body', () => {
    const read = readPriceRowForm(
      form({
        country: 'gb',
        platform: '',
        currency: 'gbp',
        amount: '999',
        introAmount: '499',
        introPeriods: '3',
        effectiveFrom: '2030-01-01T00:00',
        effectiveUntil: '',
        priceTestId: '',
        variant: '',
      }),
    );
    expect(read).toEqual({
      ok: true,
      input: {
        country: 'GB',
        currency: 'GBP',
        amount: 999,
        intro: { amount: 499, periods: 3 },
        effectiveFrom: '2030-01-01T00:00:00.000Z',
      },
    });
  });

  it('refuses half an intro offer and a malformed instant before the API sees them', () => {
    const read = readPriceRowForm(
      form({ currency: 'GBP', amount: '999', introAmount: '499', effectiveFrom: 'soon' }),
    );
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.fieldErrors.map((error) => error.path).sort()).toEqual(['effectiveFrom', 'intro']);
  });

  it('lets the schema refuse what it refuses, on the schema’s path', () => {
    const intro = readPriceRowForm(
      form({ currency: 'GBP', amount: '499', introAmount: '499', introPeriods: '1' }),
    );
    expect(intro.ok).toBe(false);
    if (!intro.ok) expect(intro.fieldErrors[0]?.path).toBe('intro.amount');

    const variant = readPriceRowForm(
      form({ currency: 'GBP', amount: '499', priceTestId: TEST_ID }),
    );
    expect(variant.ok).toBe(false);
    if (!variant.ok) expect(variant.fieldErrors[0]?.path).toBe('variant');

    const platform = readPriceRowForm(
      form({ currency: 'GBP', amount: '499', platform: 'windows' }),
    );
    expect(platform.ok).toBe(false);
  });
});

describe('readPriceEndForm', () => {
  it('needs an instant', () => {
    expect(readPriceEndForm(form({ effectiveUntil: '2030-01-01T00:00' }))).toEqual({
      ok: true,
      input: { effectiveUntil: '2030-01-01T00:00:00.000Z' },
    });
    expect(readPriceEndForm(form({})).ok).toBe(false);
    expect(readPriceEndForm(form({ effectiveUntil: 'tomorrow' })).ok).toBe(false);
  });
});

describe('readPriceTestForm', () => {
  it('reads one variant per line, in any of the three separators', () => {
    expect(readVariantLines('control = 5000\nvariant_a:3000\r\n\ncheap 2000')).toEqual([
      { key: 'control', weightBps: 5000 },
      { key: 'variant_a', weightBps: 3000 },
      { key: 'cheap', weightBps: 2000 },
    ]);
    expect(readVariantLines('Control = 50%')).toBeUndefined();
  });

  it('reads a whole test and lets the schema hold the shares to 10 000 with a control', () => {
    const good = readPriceTestForm(
      form({
        key: 'pro_q4',
        planId: PLAN_ID,
        name: 'Pro Q4',
        variants: 'control=5000\ncheap=5000',
      }),
    );
    expect(good.ok).toBe(true);

    const short = readPriceTestForm(
      form({
        key: 'pro_q4',
        planId: PLAN_ID,
        name: 'Pro Q4',
        variants: 'control=5000\ncheap=4000',
      }),
    );
    expect(short.ok).toBe(false);
    if (!short.ok) expect(short.fieldErrors[0]?.path).toBe('variants');

    const noControl = readPriceTestForm(
      form({ key: 'pro_q4', planId: PLAN_ID, name: 'Pro Q4', variants: 'a=5000\nb=5000' }),
    );
    expect(noControl.ok).toBe(false);

    const garbled = readPriceTestForm(
      form({ key: 'pro_q4', planId: PLAN_ID, name: 'Pro Q4', variants: 'control 50%' }),
    );
    expect(garbled.ok).toBe(false);
    if (!garbled.ok) expect(garbled.fieldErrors[0]?.path).toBe('variants');
  });
});

describe('readFeeRowForm', () => {
  const base = {
    stream: 'ticket_fee',
    feeType: 'pct',
    value: '250',
    currency: 'cad',
    region: 'ca',
    planId: '',
    partnerId: '',
    effectiveDate: '2026-10-01T00:00',
    min: '',
    max: '',
    note: 'launch',
    tiers: '',
  };

  it('reads a regional percentage row as the API’s body', () => {
    expect(readFeeRowForm(form(base))).toEqual({
      ok: true,
      input: {
        stream: 'ticket_fee',
        feeType: 'pct',
        value: 250,
        currency: 'CAD',
        region: 'CA',
        effectiveDate: '2026-10-01T00:00:00.000Z',
        active: true,
        note: 'launch',
      },
    });
  });

  it('sends a ladder only on a tiered row, and refuses one that is not JSON', () => {
    const tiered = readFeeRowForm(
      form({
        ...base,
        feeType: 'tiered',
        value: '250',
        tiers: '[{"upTo":5000,"bps":500},{"upTo":null,"bps":300}]',
      }),
    );
    expect(tiered.ok).toBe(true);
    if (tiered.ok) {
      expect(tiered.input.value).toBeUndefined();
      expect(tiered.input.tiers).toHaveLength(2);
    }

    const broken = readFeeRowForm(form({ ...base, feeType: 'tiered', tiers: '[{upTo:1}' }));
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.fieldErrors[0]?.path).toBe('tiers');
  });

  it('needs an effective date, and holds the floor under the ceiling', () => {
    const undated = readFeeRowForm(form({ ...base, effectiveDate: '' }));
    expect(undated.ok).toBe(false);
    if (!undated.ok) expect(undated.fieldErrors[0]?.path).toBe('effectiveDate');

    const inverted = readFeeRowForm(form({ ...base, min: '500', max: '100' }));
    expect(inverted.ok).toBe(false);
    if (!inverted.ok) expect(inverted.fieldErrors[0]?.path).toBe('min');
  });
});

describe('price row controls', () => {
  const at = (from: string, until: string | null) => ({
    effectiveFrom: from,
    effectiveUntil: until,
  });

  it('states a row by its own window at the server’s now', () => {
    expect(priceRowStateAt(at('2026-10-01T00:00:00.000Z', null), NOW)).toBe('scheduled');
    expect(priceRowStateAt(at('2026-09-01T00:00:00.000Z', null), NOW)).toBe('in_window');
    expect(priceRowStateAt(at('2026-09-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'), NOW)).toBe(
      'in_window',
    );
    // `until` is exclusive: a row ending now has ended.
    expect(priceRowStateAt(at('2026-09-01T00:00:00.000Z', NOW.toISOString()), NOW)).toBe('ended');
  });

  it('offers End while PriceBookService would end it, Withdraw while it would delete it', () => {
    /*
     * `PriceBookService.end` refuses a row whose `effectiveUntil <= now`;
     * `.withdraw` refuses one whose `effectiveFrom <= now`. Restated over
     * every state, so a new state cannot slip past with a button.
     */
    const rows = {
      scheduled: at('2026-10-01T00:00:00.000Z', null),
      in_window: at('2026-09-01T00:00:00.000Z', null),
      ended: at('2026-09-01T00:00:00.000Z', '2026-09-02T00:00:00.000Z'),
    };
    for (const state of PRICE_ROW_STATES) {
      const row = rows[state];
      const serviceEnds =
        row.effectiveUntil === null || Date.parse(row.effectiveUntil) > NOW.getTime();
      const serviceWithdraws = Date.parse(row.effectiveFrom) > NOW.getTime();
      expect(priceRowStateAt(row, NOW)).toBe(state);
      expect(priceRowControls(state)).toEqual({ end: serviceEnds, withdraw: serviceWithdraws });
    }
  });

  it('moves a test exactly along PRICE_TEST_TRANSITIONS', () => {
    for (const status of PRICE_TEST_STATUSES) {
      expect(priceTestMoves(status)).toEqual(PRICE_TEST_TRANSITIONS[status]);
    }
  });
});

describe('quoteQueryOf', () => {
  it('keeps what the route takes and drops the rest', () => {
    expect(
      quoteQueryOf({
        country: 'gb',
        platform: 'apple',
        userId: PLAN_ID,
        at: '2030-01-01T00:00',
      }),
    ).toEqual({
      country: 'GB',
      platform: 'apple',
      userId: PLAN_ID,
      at: '2030-01-01T00:00:00.000Z',
    });
    expect(quoteQueryOf({ country: 'GBR', platform: 'windows', userId: 'me', at: 'now' })).toEqual({
      country: undefined,
      platform: undefined,
      userId: undefined,
      at: undefined,
    });
    expect(quoteQueryOf({ country: ['GB', 'FR'] }).country).toBeUndefined();
  });
});

describe('lifetimePlansOf', () => {
  const plan = (overrides: Partial<Plan>): Plan =>
    PlanSchema.parse({
      id: PLAN_ID,
      slug: 'lifetime_pro',
      audience: 'consumer',
      name: 'Lifetime Pro',
      description: null,
      price: { amount: 9900, currency: 'GBP' },
      interval: 'lifetime',
      geoPricing: {},
      trialDays: 0,
      introOffer: null,
      addons: [],
      upgradePath: null,
      graceDays: 0,
      tax: null,
      categoryEligibility: [],
      countryEligibility: [],
      storeProducts: null,
      status: 'active',
      isDefault: false,
      quantityRule: null,
      firstTimeFree: false,
      updatedBy: null,
      updatedAt: '2026-09-26T00:00:00.000Z',
      ...overrides,
    });

  it('lists the lifetime plans somebody buys — not the defaults, and seeded placeholders apart', () => {
    const plans = [
      plan({}),
      plan({ slug: 'drafted', status: 'draft' }),
      plan({ slug: 'free', isDefault: true, price: null }),
      plan({ slug: 'monthly', interval: 'monthly' }),
      // What `insertPlanDefaults` writes for every paid tier: lifetime, draft, no price.
      plan({ slug: 'premium', status: 'draft', price: null }),
    ];
    const { sold, placeholders } = lifetimePlansOf(plans);
    expect(sold.map((entry) => entry.slug)).toEqual(['lifetime_pro', 'drafted']);
    expect(placeholders.map((entry) => entry.slug)).toEqual(['premium']);
  });
});
