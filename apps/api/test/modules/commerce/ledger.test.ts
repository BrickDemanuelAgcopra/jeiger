/**
 * The ledger — `PAY-1`, PDD §13 (P26 · TASK-026).
 *
 * TASK-026's third acceptance criterion, **"ledger invariant test"**, in its
 * service form. The *rules* are a pure table in
 * `packages/contracts/test/commerce.test.ts` and the *constraints* are asserted
 * against a real PostgreSQL in `test/integration/commerce.integration.test.ts`.
 * What this file covers is the three things only the service does:
 *
 * 1. **a refund is a new row and the parent moves with it**, in one
 *    transaction, with the boundary case — a full refund arriving in two parts
 *    — landing on `refunded` rather than staying `partially_refunded` for ever;
 * 2. **a reversal that would exceed the parent is refused** with an error the
 *    caller can act on, before the database has to catch it;
 * 3. **the fee is resolved and cited**, so `MON-1` is automatic rather than
 *    something seven future modules each have to remember.
 */

import { describe, expect, it, vi } from 'vitest';
import type { LedgerEntryInput, Transaction } from '@jeiger/contracts';

import { runInBrand } from '../../../src/common/brand-scope.js';
import { LedgerService } from '../../../src/modules/commerce/ledger/ledger.service.js';
import {
  LedgerParentMissingError,
  LedgerReversalTooLargeError,
} from '../../../src/modules/commerce/ledger/ledger.port.js';
import { CommerceMetrics } from '../../../src/modules/commerce/webhooks/commerce-metrics.js';
import { FakeMeter } from '../../support/fake-meter.js';
import { ALICE, TXN, fakeDataSource } from './support/commerce-fakes.js';

/** The `fee_schedule` row a priced entry cites. A real uuid — the schema checks. */
const FEE_ROW = '22222222-2626-4626-8626-262626262626';
/** P92a · the plan in force and a partner a fee row is keyed on. */
const PLAN = '33333333-2626-4626-8626-262626262626';
const PARTNER = '44444444-2626-4626-8626-262626262626';

/** An in-memory `LedgerStore` with the four methods the service uses. */
class FakeLedgerStore {
  readonly rows = new Map<string, Transaction>();
  private sequence = 0;

  seed(row: Partial<Transaction> & { id: string }): Transaction {
    const full = transaction(row);
    this.rows.set(full.id, full);
    return full;
  }

  async insert(entry: LedgerEntryInput): Promise<Transaction> {
    if (entry.providerRef != null) {
      const existing = [...this.rows.values()].find(
        (row) => row.provider === entry.provider && row.providerRef === entry.providerRef,
      );
      if (existing !== undefined) return existing;
    }
    this.sequence += 1;
    const row = transaction({
      ...(entry as Partial<Transaction>),
      id: `00000000-2626-4626-8626-${String(this.sequence).padStart(12, '0')}`,
    });
    this.rows.set(row.id, row);
    return row;
  }

  async findById(id: string): Promise<Transaction | null> {
    return this.rows.get(id) ?? null;
  }

  async findForUpdate(id: string): Promise<Transaction | null> {
    return this.rows.get(id) ?? null;
  }

  async findByProviderRef(provider: string, ref: string): Promise<Transaction | null> {
    return (
      [...this.rows.values()].find((row) => row.provider === provider && row.providerRef === ref) ??
      null
    );
  }

  async reversalsOf(parentId: string): Promise<Transaction[]> {
    return [...this.rows.values()].filter((row) => row.parentTransactionId === parentId);
  }

  async setStatus(
    id: string,
    status: Transaction['status'],
    options: { providerRef?: string } = {},
  ) {
    const row = this.rows.get(id);
    if (row === undefined) return;
    this.rows.set(id, {
      ...row,
      status,
      ...(options.providerRef === undefined ? {} : { providerRef: options.providerRef }),
    });
  }

  async setRefunded(id: string, refundedAmount: number, status: Transaction['status']) {
    const row = this.rows.get(id);
    if (row === undefined) return;
    this.rows.set(id, { ...row, refundedAmount, status });
  }
}

function transaction(overrides: Partial<Transaction> & { id?: string } = {}): Transaction {
  return {
    id: TXN,
    type: 'subscription',
    payerId: ALICE,
    payeeId: null,
    eventId: null,
    giftId: null,
    amount: 1_000,
    feeAmount: 0,
    taxAmount: 0,
    refundedAmount: 0,
    currency: 'USD',
    stream: 'subscription_consumer',
    surface: 'checkout',
    region: 'US',
    planId: null,
    provider: 'stripe',
    providerRef: 'pi_1',
    status: 'succeeded',
    parentTransactionId: null,
    feeScheduleId: null,
    partnerId: null,
    brandId: null,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    ...overrides,
  };
}

function build(
  fee: {
    feeAmount: number;
    rawAmount: number;
    clampedBy: null;
    row: { id: string; partnerId?: string | null } | null;
    currency: string;
  } = { feeAmount: 0, rawAmount: 0, clampedBy: null, row: null, currency: 'USD' },
  attribution: { plan?: string | null; planThrows?: boolean; country?: string | null } = {},
  /** TASK-107b · `HOME_BRANDS`; omitted, the port is absent, as in a root without identity. */
  homeBrandOf?: (userId: string) => Promise<string | null>,
) {
  const store = new FakeLedgerStore();
  const fees = {
    resolveFee: vi.fn(
      async (_query: Record<string, unknown>, _amount: number, _currency: string) => fee,
    ),
    explain: vi.fn(async () => []),
    partnerOf: vi.fn(async (_id: string) => PARTNER as string | null),
  };
  const plans = {
    planInForce: vi.fn(async (_userId: string, _audiences: readonly string[]) => {
      if (attribution.planThrows === true) throw new Error('plans unreachable');
      return attribution.plan === undefined ? PLAN : attribution.plan;
    }),
    audienceOf: vi.fn(async () => null),
  };
  const billing = {
    findProfile: vi.fn(async (_userId: string) =>
      attribution.country === null ? null : { country: attribution.country ?? 'DE' },
    ),
  };
  const meter = new FakeMeter();
  const service = new LedgerService(
    store as never,
    fakeDataSource(),
    fees as never,
    plans as never,
    new CommerceMetrics(meter as never),
    billing as never,
    homeBrandOf === undefined ? undefined : { homeBrandOf: vi.fn(homeBrandOf) },
  );
  return { service, store, fees, plans, billing, meter };
}

describe('LedgerService.record', () => {
  it('validates the entry before it is written', async () => {
    const { service } = build();
    await expect(
      service.record({
        type: 'subscription',
        amount: 100,
        feeAmount: 500,
        taxAmount: 0,
        currency: 'USD',
        surface: 'checkout',
        provider: 'stripe',
        status: 'succeeded',
        metadata: {},
      } as LedgerEntryInput),
    ).rejects.toThrow();
  });

  it('is idempotent on the provider reference', async () => {
    // A webhook redelivered twice must not record the revenue twice.
    const { service, store } = build();
    const entry: LedgerEntryInput = {
      type: 'subscription',
      payerId: ALICE,
      amount: 1_000,
      feeAmount: 0,
      taxAmount: 0,
      currency: 'USD',
      surface: 'system',
      provider: 'stripe',
      providerRef: 'pi_duplicate',
      status: 'succeeded',
      metadata: {},
    } as LedgerEntryInput;

    const first = await service.record(entry);
    const second = await service.record(entry);

    expect(second.id).toBe(first.id);
    expect(store.rows.size).toBe(1);
  });
});

describe('LedgerService.recordPriced', () => {
  it('resolves the fee and cites the row that priced it', async () => {
    // `MON-1` made automatic: a caller names the stream and the amount, and the
    // `fee_schedule` row that applied is found, applied and recorded.
    const { service, fees } = build({
      feeAmount: 250,
      rawAmount: 250,
      clampedBy: null,
      row: { id: FEE_ROW } as never,
      currency: 'USD',
    });

    const recorded = await service.recordPriced({
      type: 'subscription',
      payerId: ALICE,
      amount: 10_000,
      taxAmount: 0,
      currency: 'USD',
      stream: 'subscription_consumer',
      surface: 'system',
      provider: 'stripe',
      providerRef: 'pi_priced',
      status: 'succeeded',
    } as never);

    expect(fees.resolveFee).toHaveBeenCalledOnce();
    expect(recorded.feeAmount).toBe(250);
    expect(recorded.feeScheduleId).toBe(FEE_ROW);
  });

  it('records a movement with no stream without asking the fee engine', async () => {
    // A payout earns JEIGER nothing; resolving a fee for it would be a query
    // that can only answer zero.
    const { service, fees } = build();

    await service.recordPriced({
      type: 'payout',
      payeeId: ALICE,
      amount: 5_000,
      taxAmount: 0,
      currency: 'USD',
      stream: null,
      surface: 'system',
      provider: 'stripe',
      providerRef: 'po_1',
      status: 'succeeded',
    } as never);

    expect(fees.resolveFee).not.toHaveBeenCalled();
  });
});

describe('LedgerService.recordReversal', () => {
  it('writes a refund row and moves the parent’s totals with it', async () => {
    const { service, store } = build();
    const parent = store.seed({ id: TXN, amount: 1_000 });

    const refund = await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 400,
      provider: 'stripe',
      providerRef: 're_1',
      status: 'succeeded',
      surface: 'admin',
    });

    expect(refund.type).toBe('refund');
    expect(refund.parentTransactionId).toBe(parent.id);
    // The money went the other way, so the payer and payee swap.
    expect(refund.payeeId).toBe(ALICE);

    const updated = await store.findById(parent.id);
    expect(updated?.refundedAmount).toBe(400);
    expect(updated?.status).toBe('partially_refunded');
  });

  it('lands on `refunded` when a full refund arrives in two parts', async () => {
    // The boundary case. Two partial refunds totalling the whole amount must
    // not leave the row `partially_refunded` for ever.
    const { service, store } = build();
    const parent = store.seed({ id: TXN, amount: 1_000 });

    await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 600,
      provider: 'stripe',
      providerRef: 're_a',
      status: 'succeeded',
      surface: 'admin',
    });
    await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 400,
      provider: 'stripe',
      providerRef: 're_b',
      status: 'succeeded',
      surface: 'admin',
    });

    const updated = await store.findById(parent.id);
    expect(updated?.refundedAmount).toBe(1_000);
    expect(updated?.status).toBe('refunded');
  });

  it('refuses a reversal that would exceed what was charged', async () => {
    const { service, store } = build();
    const parent = store.seed({ id: TXN, amount: 1_000 });

    await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 700,
      provider: 'stripe',
      providerRef: 're_a',
      status: 'succeeded',
      surface: 'admin',
    });

    await expect(
      service.recordReversal({
        parentTransactionId: parent.id,
        type: 'refund',
        amount: 400,
        provider: 'stripe',
        providerRef: 're_b',
        status: 'succeeded',
        surface: 'admin',
      }),
    ).rejects.toBeInstanceOf(LedgerReversalTooLargeError);
  });

  it('does not count a failed reversal against the parent, so a retry can succeed', async () => {
    // A refund that failed moved no money. Counting it would exhaust the
    // parent's balance and make the retry impossible.
    const { service, store } = build();
    const parent = store.seed({ id: TXN, amount: 1_000 });

    await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 1_000,
      provider: 'stripe',
      providerRef: 're_failed',
      status: 'failed',
      surface: 'admin',
    });

    const retry = await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 1_000,
      provider: 'stripe',
      providerRef: 're_retry',
      status: 'succeeded',
      surface: 'admin',
    });

    expect(retry.amount).toBe(1_000);
    expect((await store.findById(parent.id))?.status).toBe('refunded');
  });

  it('refuses a reversal of a transaction that does not exist', async () => {
    const { service } = build();
    await expect(
      service.recordReversal({
        parentTransactionId: TXN,
        type: 'refund',
        amount: 1,
        provider: 'stripe',
        status: 'succeeded',
        surface: 'admin',
      }),
    ).rejects.toBeInstanceOf(LedgerParentMissingError);
  });

  it('carries no fee of its own', async () => {
    // Whether the platform keeps its commission on a refunded charge is a
    // commercial decision nothing in the documents answers; recording zero and
    // leaving the parent's `fee_amount` standing is the neutral reading.
    const { service, store } = build();
    const parent = store.seed({ id: TXN, amount: 1_000, feeAmount: 50 });

    const refund = await service.recordReversal({
      parentTransactionId: parent.id,
      type: 'refund',
      amount: 1_000,
      provider: 'stripe',
      providerRef: 're_1',
      status: 'succeeded',
      surface: 'admin',
    });

    expect(refund.feeAmount).toBe(0);
    expect((await store.findById(parent.id))?.feeAmount).toBe(50);
  });
});

describe('LedgerService.advance', () => {
  it('refuses a transition the state machine does not allow', async () => {
    // The most valuable refusal: a dunning retry is a *new* PaymentIntent and
    // must be a new row, or attempt three overwrites the evidence of one and two.
    const { service, store } = build();
    store.seed({ id: TXN, status: 'failed' });

    const result = await service.advance(TXN, 'succeeded');
    expect(result?.status).toBe('failed');
  });

  it('advances an allowed transition and attaches the provider reference', async () => {
    const { service, store } = build();
    store.seed({ id: TXN, status: 'pending', providerRef: null });

    const result = await service.advance(TXN, 'succeeded', 'pi_late');
    expect(result?.status).toBe('succeeded');
    expect(result?.providerRef).toBe('pi_late');
  });

  it('answers null for a transaction it does not hold', async () => {
    const { service } = build();
    expect(await service.advance(TXN, 'succeeded')).toBeNull();
  });
});

/*
 * P92a · TASK-092a — rule 4: the ledger fills what it can, cites the partner and
 * counts what is still missing, and never refuses money over a report.
 */
describe('attribution (MON-5)', () => {
  const sale = {
    type: 'consumable',
    payerId: ALICE,
    amount: 599,
    taxAmount: 0,
    currency: 'USD',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    status: 'pending',
  } as const;

  const UNATTRIBUTED = 'jeiger.commerce.ledger_unattributed';

  it('fills the payer’s plan in force before resolving the fee, so a plan-keyed row can apply', async () => {
    const { service, fees, plans } = build();

    const recorded = await service.recordPriced({ ...sale, region: 'US' } as never);

    expect(plans.planInForce).toHaveBeenCalledWith(ALICE, ['consumer']);
    expect(fees.resolveFee.mock.calls[0]?.[0]).toMatchObject({ planId: PLAN, region: 'US' });
    expect(recorded.planId).toBe(PLAN);
  });

  it('believes a plan the caller named and does not ask for another', async () => {
    const { service, plans } = build();
    const other = '55555555-2626-4626-8626-262626262626';

    const recorded = await service.recordPriced({ ...sale, region: 'US', planId: other } as never);

    expect(plans.planInForce).not.toHaveBeenCalled();
    expect(recorded.planId).toBe(other);
  });

  it('falls back to the billing country when the request could not be placed', async () => {
    const { service, fees, billing } = build();

    const recorded = await service.recordPriced({ ...sale } as never);

    expect(billing.findProfile).toHaveBeenCalledWith(ALICE);
    expect(fees.resolveFee.mock.calls[0]?.[0]).toMatchObject({ region: 'DE' });
    expect(recorded.region).toBe('DE');
  });

  it('copies the partner off the fee row that priced it', async () => {
    const { service } = build({
      feeAmount: 30,
      rawAmount: 30,
      clampedBy: null,
      row: { id: FEE_ROW, partnerId: PARTNER },
      currency: 'USD',
    });

    const recorded = await service.recordPriced({ ...sale, region: 'US' } as never);

    expect(recorded.feeScheduleId).toBe(FEE_ROW);
    expect(recorded.partnerId).toBe(PARTNER);
  });

  it('asks the fee engine for the partner of a row a caller cited itself', async () => {
    const { service, fees } = build();

    const recorded = await service.record({
      ...sale,
      region: 'US',
      feeAmount: 30,
      feeScheduleId: FEE_ROW,
      metadata: {},
    } as LedgerEntryInput);

    expect(fees.partnerOf).toHaveBeenCalledWith(FEE_ROW);
    expect(recorded.partnerId).toBe(PARTNER);
  });

  it('counts a gap and still records the money when a dimension cannot be found', async () => {
    const { service, store, meter } = build(undefined, { plan: null, country: null });

    const recorded = await service.recordPriced({ ...sale } as never);

    expect(store.rows.get(recorded.id)).toBeDefined();
    const gaps = meter.added.filter((entry) => entry.name === UNATTRIBUTED);
    expect(gaps.map((entry) => entry.attributes['dimension']).toSorted()).toEqual([
      'plan',
      'region',
    ]);
    expect(gaps.every((entry) => entry.attributes['type'] === 'consumable')).toBe(true);
  });

  it('treats an unreachable plan store as a gap, never as a failed record', async () => {
    const { service, meter } = build(undefined, { planThrows: true });

    const recorded = await service.recordPriced({ ...sale, region: 'US' } as never);

    expect(recorded.planId).toBeNull();
    expect(meter.added.find((entry) => entry.name === UNATTRIBUTED)?.attributes).toEqual({
      type: 'consumable',
      dimension: 'plan',
    });
  });

  it('asks for no plan and no region on a payout that earned nothing', async () => {
    const { service, plans, billing, meter } = build();

    await service.record({
      type: 'payout',
      payeeId: ALICE,
      amount: 1_000,
      feeAmount: 0,
      taxAmount: 0,
      currency: 'USD',
      surface: 'system',
      provider: 'stripe',
      status: 'pending',
      metadata: {},
    } as LedgerEntryInput);

    expect(plans.planInForce).not.toHaveBeenCalled();
    expect(billing.findProfile).not.toHaveBeenCalled();
    expect(meter.added.filter((entry) => entry.name === UNATTRIBUTED)).toEqual([]);
  });

  it('carries the parent’s partner onto a reversal', async () => {
    const { service, store } = build();
    store.seed({ id: TXN, partnerId: PARTNER, planId: PLAN });

    const reversal = await service.recordReversal({
      parentTransactionId: TXN,
      type: 'refund',
      amount: 100,
      surface: 'admin',
      provider: 'stripe',
      status: 'succeeded',
    } as never);

    expect(reversal.partnerId).toBe(PARTNER);
    expect(reversal.planId).toBe(PLAN);
  });
});

describe('the brand a movement went through (TASK-107b, ADR-170 §4)', () => {
  const ACME = 'acacacac-0000-4000-8000-000000000001';
  const ZENITH = 'acacacac-0000-4000-8000-000000000002';
  const sale = {
    type: 'consumable',
    payerId: ALICE,
    amount: 599,
    taxAmount: 0,
    currency: 'USD',
    region: 'US',
    stream: 'consumables',
    surface: 'checkout',
    provider: 'stripe',
    status: 'pending',
  } as const;

  it('is the paying account’s home brand, and the fee is resolved by that same brand', async () => {
    const { service, fees } = build(undefined, {}, async () => ACME);
    // Even on another brand's request: the payer pays their own storefront's prices.
    const recorded = await runInBrand({ slug: 'zenith', id: ZENITH }, () =>
      service.recordPriced({ ...sale } as never),
    );
    expect(recorded.brandId).toBe(ACME);
    expect(fees.resolveFee.mock.calls[0]?.[0]).toMatchObject({ brandId: ACME });
  });

  it('is the core for a core payer on a brand’s request', async () => {
    const { service, fees } = build(undefined, {}, async () => null);
    const recorded = await runInBrand({ slug: 'acme', id: ACME }, () =>
      service.recordPriced({ ...sale } as never),
    );
    expect(recorded.brandId).toBeNull();
    expect(fees.resolveFee.mock.calls[0]?.[0]).toMatchObject({ brandId: null });
  });

  it('is the request’s brand when no account pays, and the core outside any request', async () => {
    const { service } = build(undefined, {}, async () => ACME);
    const guest = { ...sale, payerId: undefined };
    const onAcme = await runInBrand({ slug: 'acme', id: ACME }, () =>
      service.recordPriced(guest as never),
    );
    expect(onAcme.brandId).toBe(ACME);
    expect((await service.recordPriced(guest as never)).brandId).toBeNull();
  });

  it('believes a caller that names the brand, null included, and asks nobody', async () => {
    const homeBrandOf = vi.fn(async () => ACME);
    const { service } = build(undefined, {}, homeBrandOf);
    const named = await service.record({
      ...sale,
      feeAmount: 0,
      metadata: {},
      brandId: ZENITH,
    } as LedgerEntryInput);
    expect(named.brandId).toBe(ZENITH);
    const core = await service.record({
      ...sale,
      feeAmount: 0,
      metadata: {},
      brandId: null,
    } as LedgerEntryInput);
    expect(core.brandId).toBeNull();
    expect(homeBrandOf).not.toHaveBeenCalled();
  });

  it('falls back to the request’s brand when the home brand cannot be read — never a failed record', async () => {
    const { service } = build(undefined, {}, async () => {
      throw new Error('users unreachable');
    });
    const recorded = await runInBrand({ slug: 'acme', id: ACME }, () =>
      service.record({ ...sale, feeAmount: 0, metadata: {} } as LedgerEntryInput),
    );
    expect(recorded.brandId).toBe(ACME);
  });

  it('carries the parent’s brand onto a reversal, wherever the refund is asked from', async () => {
    const { service, store } = build(undefined, {}, async () => null);
    store.seed({ id: TXN, brandId: ACME });
    const reversal = await runInBrand({ slug: 'zenith', id: ZENITH }, () =>
      service.recordReversal({
        parentTransactionId: TXN,
        type: 'refund',
        amount: 100,
        surface: 'admin',
        provider: 'stripe',
        status: 'succeeded',
      } as never),
    );
    expect(reversal.brandId).toBe(ACME);
  });
});
