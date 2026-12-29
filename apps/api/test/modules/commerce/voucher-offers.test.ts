/**
 * Merchant voucher offers and their review (TASK-338 · `PAY-4`, PRD §12 q1517).
 *
 * The limits and the state machine are contracts functions with their own
 * tests. Here: who may do what to an offer, in which order the service asks,
 * and that a decision is audited.
 */

import type { VoucherOfferStatus, VoucherOfferWrite } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { VoucherOfferService } from '../../../src/modules/commerce/vouchers/voucher-offer.service.js';
import type { VoucherOfferRow } from '../../../src/modules/commerce/vouchers/voucher-offer.store.js';

const BUSINESS = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const MEMBER = '33333333-3333-4333-8333-333333333333';
const ADMIN = '44444444-4444-4444-8444-444444444444';
const NOW = new Date('2026-12-29T12:00:00Z');
const RULES = { maxFaceMinor: 50_000, maxDiscountPercent: 60, promoMaxDays: 365, promoMinDays: 14 };

const DEAL: VoucherOfferWrite = {
  kind: 'deal',
  title: '$50 for $30',
  finePrint: 'One per table.',
  paidMinor: 3000,
  faceMinor: 5000,
  currency: 'USD',
  promoEndsAt: '2027-03-29T12:00:00.000Z',
  quantityCap: 100,
};

function harness(options: { rules?: typeof RULES | null } = {}) {
  const rows = new Map<string, VoucherOfferRow>();
  const audits: Record<string, unknown>[] = [];
  const rowOf = (
    id: string,
    businessId: string,
    write: VoucherOfferWrite,
    status: VoucherOfferStatus,
  ) =>
    ({
      id,
      businessId,
      kind: write.kind,
      title: write.title,
      finePrint: write.finePrint,
      paidMinor: String(write.paidMinor),
      faceMinor: String(write.faceMinor),
      currency: write.currency,
      promoEndsAt: write.promoEndsAt === null ? null : new Date(write.promoEndsAt),
      quantityCap: write.quantityCap,
      soldCount: 0,
      status,
      reviewNote: null,
      updatedAt: NOW,
    }) satisfies VoucherOfferRow;
  const store = {
    transaction: async <T>(work: (manager: unknown) => Promise<T>) => work({}),
    listForBusiness: async (businessId: string) =>
      [...rows.values()].filter((row) => row.businessId === businessId),
    listByStatus: async (status: string) =>
      [...rows.values()].filter((row) => row.status === status),
    find: async (id: string) => rows.get(id) ?? null,
    findForUpdate: async (_manager: unknown, id: string) => rows.get(id) ?? null,
    insert: async (businessId: string, write: VoucherOfferWrite) => {
      const row = rowOf(`offer-${String(rows.size + 1)}`, businessId, write, 'draft');
      rows.set(row.id, row);
      return row;
    },
    rewrite: vi.fn(async (_manager: unknown, id: string, write: VoucherOfferWrite) => {
      const current = rows.get(id);
      if (current !== undefined) rows.set(id, rowOf(id, current.businessId, write, current.status));
    }),
    setStatus: async (
      _manager: unknown,
      id: string,
      status: VoucherOfferStatus,
      review?: { note: string | null },
    ) => {
      const current = rows.get(id);
      if (current !== undefined) {
        rows.set(id, { ...current, status, reviewNote: review?.note ?? current.reviewNote });
      }
    },
  };
  const service = new VoucherOfferService(
    store as never,
    {
      get: async () => {
        if (options.rules === null) throw new Error('unset');
        return options.rules ?? RULES;
      },
    } as never,
    { record: async (entry: Record<string, unknown>) => void audits.push(entry) } as never,
  );
  const seed = (status: VoucherOfferStatus, businessId = BUSINESS, write = DEAL) => {
    const row = rowOf(`seed-${String(rows.size + 1)}`, businessId, write, status);
    rows.set(row.id, row);
    return row.id;
  };
  return { service, store, rows, audits, seed };
}

describe('writing an offer', () => {
  it('saves a draft that passes the limits, and names each box that does not', async () => {
    const h = harness();
    const offer = await h.service.create(BUSINESS, DEAL, MEMBER, NOW);
    expect(offer).toMatchObject({
      status: 'draft',
      paidMinor: 3000,
      faceMinor: 5000,
      soldCount: 0,
    });

    await expect(
      h.service.create(BUSINESS, { ...DEAL, paidMinor: 1000 }, MEMBER, NOW),
    ).rejects.toMatchObject({
      reason: 'invalid',
      fieldErrors: [expect.objectContaining({ path: 'paidMinor', code: 'discount_too_large' })],
    });
    expect(h.rows.size).toBe(1);
  });

  it('is closed until the limits are set, while the list still reads', async () => {
    const h = harness({ rules: null });
    await expect(h.service.create(BUSINESS, DEAL, MEMBER, NOW)).rejects.toMatchObject({
      reason: 'not_open',
    });
    expect(await h.service.listFor(BUSINESS)).toEqual({ rules: null, items: [] });
  });

  it('can be rewritten only before it is submitted, and only by its own business', async () => {
    const h = harness();
    const draft = h.seed('draft');
    expect(
      (await h.service.rewrite(BUSINESS, draft, { ...DEAL, title: 'Lunch for two' }, NOW)).title,
    ).toBe('Lunch for two');

    for (const status of ['in_review', 'approved', 'paused', 'ended'] as const) {
      // eslint-disable-next-line no-await-in-loop -- four independent refusals.
      await expect(h.service.rewrite(BUSINESS, h.seed(status), DEAL, NOW)).rejects.toMatchObject({
        reason: 'locked',
      });
    }
    await expect(h.service.rewrite(OTHER, draft, DEAL, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('moving an offer', () => {
  it('a merchant submits, withdraws, pauses, resumes and ends — and cannot approve', async () => {
    const h = harness();
    const id = h.seed('draft');
    expect((await h.service.move(BUSINESS, id, 'in_review', NOW)).status).toBe('in_review');
    await expect(h.service.move(BUSINESS, id, 'approved', NOW)).rejects.toMatchObject({
      reason: 'invalid_transition',
    });
    expect((await h.service.move(BUSINESS, id, 'draft', NOW)).status).toBe('draft');

    const live = h.seed('approved');
    expect((await h.service.move(BUSINESS, live, 'paused', NOW)).status).toBe('paused');
    expect((await h.service.move(BUSINESS, live, 'approved', NOW)).status).toBe('approved');
    expect((await h.service.move(BUSINESS, live, 'ended', NOW)).status).toBe('ended');
    await expect(h.service.move(BUSINESS, live, 'draft', NOW)).rejects.toMatchObject({
      reason: 'invalid_transition',
    });
  });

  it('judges the terms again when it is submitted: a deal whose end has come too close is refused', async () => {
    const h = harness();
    const id = h.seed('draft', BUSINESS, { ...DEAL, promoEndsAt: '2027-01-02T00:00:00.000Z' });
    await expect(h.service.move(BUSINESS, id, 'in_review', NOW)).rejects.toMatchObject({
      reason: 'invalid',
      fieldErrors: [expect.objectContaining({ path: 'promoEndsAt', code: 'too_soon' })],
    });
    expect(h.rows.get(id)?.status).toBe('draft');
  });

  it('with the switch off, nothing new is submitted or resumed, and what is on sale can still stop', async () => {
    const h = harness({ rules: null });
    await expect(h.service.move(BUSINESS, h.seed('draft'), 'in_review', NOW)).rejects.toMatchObject(
      {
        reason: 'not_open',
      },
    );
    await expect(h.service.move(BUSINESS, h.seed('paused'), 'approved', NOW)).rejects.toMatchObject(
      {
        reason: 'not_open',
      },
    );
    expect((await h.service.move(BUSINESS, h.seed('approved'), 'paused', NOW)).status).toBe(
      'paused',
    );
    expect((await h.service.move(BUSINESS, h.seed('approved'), 'ended', NOW)).status).toBe('ended');
  });

  it('refuses another business’s offer as if it were not there', async () => {
    const h = harness();
    await expect(h.service.move(OTHER, h.seed('draft'), 'in_review', NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the platform’s review', () => {
  it('approves or rejects an offer in review, with the reason kept and the decision audited', async () => {
    const h = harness();
    const good = h.seed('in_review');
    const bad = h.seed('in_review');
    expect((await h.service.decide(good, { approve: true }, ADMIN)).status).toBe('approved');
    expect(
      await h.service.decide(
        bad,
        { approve: false, note: ' The fine print names no days. ' },
        ADMIN,
      ),
    ).toMatchObject({ status: 'rejected', reviewNote: 'The fine print names no days.' });

    expect(h.audits.map((entry) => [entry['action'], entry['entityId'], entry['actorId']])).toEqual(
      [
        ['voucher.offer.approve', good, ADMIN],
        ['voucher.offer.reject', bad, ADMIN],
      ],
    );
    expect(await h.service.queue('in_review')).toEqual([]);
  });

  it('decides only what is in review, and nothing twice', async () => {
    const h = harness();
    const id = h.seed('in_review');
    await h.service.decide(id, { approve: true }, ADMIN);
    await expect(h.service.decide(id, { approve: true }, ADMIN)).rejects.toMatchObject({
      reason: 'invalid_transition',
    });
    await expect(h.service.decide(h.seed('draft'), { approve: true }, ADMIN)).rejects.toMatchObject(
      {
        reason: 'invalid_transition',
      },
    );
    await expect(h.service.decide('nope', { approve: true }, ADMIN)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(h.audits).toHaveLength(1);
  });

  it('can take an offer off sale, audited', async () => {
    const h = harness();
    const id = h.seed('approved');
    expect((await h.service.adminMove(id, 'paused', ADMIN)).status).toBe('paused');
    expect((await h.service.adminMove(id, 'ended', ADMIN)).status).toBe('ended');
    expect(h.audits.map((entry) => entry['action'])).toEqual([
      'voucher.offer.pause',
      'voucher.offer.end',
    ]);
    await expect(h.service.adminMove(h.seed('draft'), 'paused', ADMIN)).rejects.toMatchObject({
      reason: 'invalid_transition',
    });
  });
});
