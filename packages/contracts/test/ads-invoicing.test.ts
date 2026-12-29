/**
 * Invoicing email placements and syndicated spend on the daily advertising
 * invoice (TASK-106k · `MON-3`; ADR-169). Property-tested:
 *
 * - the invoice is the sum of its three parts, each rounded down once, so an
 *   advertiser is never charged a fraction and never more than was accrued;
 * - an email booking's send groups, billed across any number of invoices,
 *   never cost more than `emailAdChargeOf` of all its sends;
 * - over any history of network restatements and billing runs, what was
 *   billed of each syndicated day is, once everything is billed, exactly what
 *   the network last reported — never twice, never a negative invoice;
 * - the split's lines and markets each sum to the invoice.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_REVENUE_LINES,
  AdInvoiceSplitSchema,
  adChannelInvoiceSplit,
  adCreditBalanceOf,
  adCardRetryAt,
  adCreditVoidable,
  adInvoiceTotalOf,
  applyAdCredit,
  emailAdChargeOf,
  emailSendMillisOf,
  syndicatedToInvoice,
  type SyndicatedDayToBill,
} from '../src/index.js';

const MARKETS = ['CA', 'GB', 'US', null] as const;

describe('the invoice total', () => {
  it('rounds each part down on its own and sums them', () => {
    expect(
      adInvoiceTotalOf({ spendMillis: 12_999, emailMillis: 4_500, syndicatedMinor: 700 }),
    ).toEqual({ auctionMinor: 12, emailMinor: 4, syndicatedMinor: 700, amountMinor: 716 });
    expect(() => adInvoiceTotalOf({ spendMillis: 0, emailMillis: 0, syndicatedMinor: -1 })).toThrow(
      RangeError,
    );
  });

  it('never charges a fraction or more than was accrued (2 000 runs)', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 10 ** 12 }),
        fc.nat({ max: 10 ** 12 }),
        fc.nat({ max: 10 ** 9 }),
        (spendMillis, emailMillis, syndicatedMinor) => {
          const total = adInvoiceTotalOf({ spendMillis, emailMillis, syndicatedMinor });
          expect(total.amountMinor).toBe(
            total.auctionMinor + total.emailMinor + total.syndicatedMinor,
          );
          expect(total.auctionMinor * 1000).toBeLessThanOrEqual(spendMillis);
          expect(spendMillis - total.auctionMinor * 1000).toBeLessThan(1000);
          expect(total.emailMinor * 1000).toBeLessThanOrEqual(emailMillis);
          expect(emailMillis - total.emailMinor * 1000).toBeLessThan(1000);
        },
      ),
      { numRuns: 2_000 },
    );
  });
});

describe('email sends', () => {
  it('a send group costs its price per thousand times its recipients, in milli-minor units', () => {
    expect(emailSendMillisOf(2_500, 1_000)).toBe(2_500_000);
    expect(emailSendMillisOf(2_500, 3)).toBe(7_500);
    expect(() => emailSendMillisOf(-1, 3)).toThrow(RangeError);
    expect(() => emailSendMillisOf(10, 1.5)).toThrow(RangeError);
  });

  it('billed across any invoices, a booking never costs more than its sends do (1 000 runs)', () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 100_000 }),
        fc.array(fc.nat({ max: 50_000 }), { minLength: 1, maxLength: 40 }),
        fc.array(fc.nat({ max: 40 }), { maxLength: 10 }),
        (price, groups, cuts) => {
          // Split the send groups into consecutive invoices at random cut points.
          const points = [...new Set(cuts.map((cut) => cut % (groups.length + 1)))].toSorted(
            (a, b) => a - b,
          );
          const bounds = [0, ...points, groups.length];
          let charged = 0;
          for (let index = 1; index < bounds.length; index += 1) {
            const slice = groups.slice(bounds[index - 1], bounds[index]);
            const millis = slice.reduce(
              (sum, recipients) => sum + emailSendMillisOf(price, recipients),
              0,
            );
            charged += adInvoiceTotalOf({
              spendMillis: 0,
              emailMillis: millis,
              syndicatedMinor: 0,
            }).emailMinor;
          }
          const sends = groups.reduce((sum, recipients) => sum + recipients, 0);
          const whole = emailAdChargeOf(price, sends);
          expect(charged).toBeLessThanOrEqual(whole);
          // At most one minor unit is forgone per invoice.
          expect(whole - charged).toBeLessThan(bounds.length);
        },
      ),
      { numRuns: 1_000 },
    );
  });
});

const day = (dailyId: string, gross: number, billed: number): SyndicatedDayToBill => ({
  dailyId,
  grossMinor: gross,
  shareMinor: Math.floor(gross * 0.3),
  billedGrossMinor: billed,
  billedShareMinor: Math.floor(billed * 0.3),
});

describe('syndicated days', () => {
  it('bills each day’s difference, and claims nothing while the net is not positive', () => {
    expect(syndicatedToInvoice([day('a', 1_000, 0), day('b', 500, 500)])).toEqual({
      lines: [{ dailyId: 'a', grossMinor: 1_000, shareMinor: 300 }],
      grossMinor: 1_000,
      shareMinor: 300,
    });
    // Restated down by 400 and a new day of 300: a credit with nothing to net it against waits.
    expect(syndicatedToInvoice([day('a', 600, 1_000), day('c', 300, 0)])).toEqual({
      lines: [],
      grossMinor: 0,
      shareMinor: 0,
    });
    // A new day of 900 outweighs it: both are claimed.
    expect(syndicatedToInvoice([day('a', 600, 1_000), day('d', 900, 0)]).grossMinor).toBe(500);
  });

  it('over any restatements and runs, billed equals reported once all is billed (1 000 runs)', () => {
    const step = fc.oneof(
      fc.record({
        kind: fc.constant('report' as const),
        day: fc.nat({ max: 5 }),
        gross: fc.nat({ max: 100_000 }),
      }),
      fc.constant({ kind: 'bill' as const }),
    );
    fc.assert(
      fc.property(
        fc.array(step, { maxLength: 60 }),
        fc.integer({ min: 0, max: 100 }),
        (steps, pct) => {
          const reported = new Map<string, { gross: number; share: number }>();
          const billed = new Map<string, { gross: number; share: number }>();
          const invoices: number[] = [];
          const bill = () => {
            const result = syndicatedToInvoice(
              [...reported].map(([dailyId, now]) => ({
                dailyId,
                grossMinor: now.gross,
                shareMinor: now.share,
                billedGrossMinor: billed.get(dailyId)?.gross ?? 0,
                billedShareMinor: billed.get(dailyId)?.share ?? 0,
              })),
            );
            expect(result.grossMinor).toBeGreaterThanOrEqual(0);
            expect(result.grossMinor).toBe(
              result.lines.reduce((sum, line) => sum + line.grossMinor, 0),
            );
            for (const line of result.lines) {
              const before = billed.get(line.dailyId) ?? { gross: 0, share: 0 };
              billed.set(line.dailyId, {
                gross: before.gross + line.grossMinor,
                share: before.share + line.shareMinor,
              });
            }
            if (result.grossMinor > 0) invoices.push(result.grossMinor);
          };
          for (const next of steps) {
            if (next.kind === 'bill') bill();
            else {
              reported.set(`day-${next.day}`, {
                gross: next.gross,
                share: Math.floor((next.gross * pct) / 100),
              });
            }
          }
          // Every invoice raised was positive.
          expect(invoices.every((amount) => amount > 0)).toBe(true);
          // A final run with a fresh positive day bills every outstanding difference.
          reported.set('final', { gross: 10 ** 7, share: 0 });
          bill();
          for (const [dailyId, now] of reported) {
            expect(billed.get(dailyId)?.gross ?? 0).toBe(now.gross);
            expect(billed.get(dailyId)?.share ?? 0).toBe(now.share);
          }
        },
      ),
      { numRuns: 1_000 },
    );
  });
});

describe('the split', () => {
  it('names email and syndicated lines beside CPC and CPM', () => {
    expect(AD_REVENUE_LINES).toEqual(['cpc', 'cpm', 'email', 'syndicated']);
    const total = adInvoiceTotalOf({ spendMillis: 5_000, emailMillis: 3_000, syndicatedMinor: 2 });
    expect(
      adChannelInvoiceSplit({
        total,
        auction: [{ bidModel: 'cpc', market: 'CA', spendMillis: 5_000 }],
        email: [{ market: 'GB', millis: 3_000 }],
        syndicated: [{ market: 'CA', grossMinor: 2 }],
      }),
    ).toEqual({
      lines: [
        { line: 'cpc', amount: 5 },
        { line: 'email', amount: 3 },
        { line: 'syndicated', amount: 2 },
      ],
      markets: [
        { market: 'CA', amount: 7 },
        { market: 'GB', amount: 3 },
      ],
    });
  });

  it('lines and markets each sum to the invoice (2 000 runs)', () => {
    const market = fc.constantFrom(...MARKETS);
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            bidModel: fc.constantFrom('cpc' as const, 'cpm' as const),
            market,
            spendMillis: fc.nat({ max: 10 ** 9 }),
          }),
          { maxLength: 6 },
        ),
        fc.array(fc.record({ market, millis: fc.nat({ max: 10 ** 9 }) }), { maxLength: 6 }),
        fc.array(fc.record({ market, grossMinor: fc.integer({ min: -10_000, max: 10 ** 6 }) }), {
          maxLength: 6,
        }),
        (auction, email, syndicatedDays) => {
          const syndicatedNet = Math.max(
            0,
            syndicatedDays.reduce((sum, entry) => sum + entry.grossMinor, 0),
          );
          const total = adInvoiceTotalOf({
            spendMillis: auction.reduce((sum, part) => sum + part.spendMillis, 0),
            emailMillis: email.reduce((sum, part) => sum + part.millis, 0),
            syndicatedMinor: syndicatedNet,
          });
          const split = adChannelInvoiceSplit({
            total,
            auction,
            email,
            syndicated: syndicatedNet === 0 ? [] : syndicatedDays,
          });
          expect(AdInvoiceSplitSchema.safeParse(split).success).toBe(true);
          expect(split.lines.reduce((sum, line) => sum + line.amount, 0)).toBe(total.amountMinor);
          expect(split.markets.reduce((sum, entry) => sum + entry.amount, 0)).toBe(
            total.amountMinor,
          );
        },
      ),
      { numRuns: 2_000 },
    );
  });
});

/** An invoice's parts as the credit tests state them. */
function totalOf(spendMillis: number, emailMillis: number, syndicatedMinor: number) {
  return adInvoiceTotalOf({ spendMillis, emailMillis, syndicatedMinor });
}

describe('ad credits (TASK-318)', () => {
  it('spends at most the balance and at most the auction part, and keeps the sum', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        fc.integer({ min: -100, max: 10_000 }),
        (spendMillis, emailMillis, syndicatedMinor, balance) => {
          const gross = totalOf(spendMillis, emailMillis, syndicatedMinor);
          const { total, creditMinor } = applyAdCredit(gross, balance);
          expect(creditMinor).toBeGreaterThanOrEqual(0);
          expect(creditMinor).toBeLessThanOrEqual(Math.max(0, balance));
          expect(creditMinor).toBeLessThanOrEqual(gross.auctionMinor);
          // A credit never touches what was bought at a stated price.
          expect(total.emailMinor).toBe(gross.emailMinor);
          expect(total.syndicatedMinor).toBe(gross.syndicatedMinor);
          expect(total.auctionMinor).toBe(gross.auctionMinor - creditMinor);
          expect(total.amountMinor).toBe(gross.amountMinor - creditMinor);
          expect(total.amountMinor).toBe(
            total.auctionMinor + total.emailMinor + total.syndicatedMinor,
          );
          expect(total.amountMinor).toBeGreaterThanOrEqual(0);
          // Nothing is left unspent while there is auction spend to spend it on.
          if (balance > 0 && creditMinor < balance) expect(total.auctionMinor).toBe(0);
        },
      ),
    );
  });

  it('leaves an invoice alone when there is no credit, or no auction spend', () => {
    const gross = totalOf(1_234_567, 0, 0);
    expect(applyAdCredit(gross, 0)).toEqual({ total: gross, creditMinor: 0 });
    const emailOnly = totalOf(0, 900_000, 40);
    expect(applyAdCredit(emailOnly, 5_000)).toEqual({ total: emailOnly, creditMinor: 0 });
    expect(() => applyAdCredit(gross, 1.5)).toThrow(RangeError);
  });

  it('sums a ledger, and a random history of grants, spends and voids never goes negative', () => {
    expect(
      adCreditBalanceOf([
        { kind: 'grant', amountMinor: 500 },
        { kind: 'apply', amountMinor: 120 },
        { kind: 'void', amountMinor: 380 },
      ]),
    ).toBe(0);
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.record({
              act: fc.constant('grant' as const),
              n: fc.integer({ min: 1, max: 5_000 }),
            }),
            fc.record({ act: fc.constant('bill' as const), n: fc.integer({ min: 0, max: 9e6 }) }),
            fc.record({ act: fc.constant('void' as const), n: fc.nat(20) }),
          ),
          { maxLength: 40 },
        ),
        (history) => {
          const entries: { kind: 'grant' | 'apply' | 'void'; amountMinor: number }[] = [];
          const voided = new Set<number>();
          for (const step of history) {
            const balance = adCreditBalanceOf(entries);
            if (step.act === 'grant') entries.push({ kind: 'grant', amountMinor: step.n });
            if (step.act === 'bill') {
              const { creditMinor } = applyAdCredit(totalOf(step.n, 0, 0), balance);
              if (creditMinor > 0) entries.push({ kind: 'apply', amountMinor: creditMinor });
            }
            if (step.act === 'void') {
              const at = step.n % Math.max(1, entries.length);
              const named = entries[at];
              if (named === undefined) continue;
              const verdict = adCreditVoidable(named, voided.has(at), balance);
              if ('amountMinor' in verdict) {
                voided.add(at);
                expect(verdict.amountMinor).toBeLessThanOrEqual(named.amountMinor);
                entries.push({ kind: 'void', amountMinor: verdict.amountMinor });
              }
            }
            expect(adCreditBalanceOf(entries)).toBeGreaterThanOrEqual(0);
          }
        },
      ),
    );
  });

  it('refuses to void what is not a grant, what was voided, and what is already spent', () => {
    const grant = { kind: 'grant' as const, amountMinor: 300 };
    expect(adCreditVoidable(grant, false, 300)).toEqual({ amountMinor: 300 });
    expect(adCreditVoidable(grant, false, 120)).toEqual({ amountMinor: 120 });
    expect(adCreditVoidable(grant, false, 0)).toEqual({ refusal: 'nothing_left' });
    expect(adCreditVoidable(grant, true, 300)).toEqual({ refusal: 'already_voided' });
    expect(adCreditVoidable({ kind: 'apply', amountMinor: 300 }, false, 300)).toEqual({
      refusal: 'not_a_grant',
    });
  });
});

describe('retrying a declined card (TASK-318, q516)', () => {
  const FAILED = new Date('2026-12-01T10:00:00Z');

  it('retries on the stated days after each decline, then stops', () => {
    expect(adCardRetryAt([3, 5], 1, FAILED, 'card_declined')?.toISOString()).toBe(
      '2026-12-04T10:00:00.000Z',
    );
    expect(adCardRetryAt([3, 5], 2, FAILED, 'card_declined')?.toISOString()).toBe(
      '2026-12-06T10:00:00.000Z',
    );
    expect(adCardRetryAt([3, 5], 3, FAILED, 'card_declined')).toBeNull();
  });

  it('never retries with an empty schedule, which is how it ships, or with no card to charge', () => {
    expect(adCardRetryAt([], 1, FAILED, 'card_declined')).toBeNull();
    expect(adCardRetryAt([3, 5], 1, FAILED, 'no_method')).toBeNull();
    expect(adCardRetryAt([3], 0, FAILED, null)).toBeNull();
  });
});
