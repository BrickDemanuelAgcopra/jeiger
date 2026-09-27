/**
 * `SettlementPayService` (P77 · `CS-8`; ADR-054, ADR-085): the link is the
 * identity, the refusals come in the P53 order, an open intent is reused
 * rather than doubled, and a new intent is recorded before Stripe is asked.
 */

import { describe, expect, it } from 'vitest';

import { SettlementPayService } from '../../../../src/modules/commerce/settlements/settlement-pay.service.js';
import { hashPayToken } from '../../../../src/modules/commerce/settlements/settlement-pay-token.js';
import { SettlementService } from '../../../../src/modules/commerce/settlements/settlement.service.js';
import { FakeAudit, FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
import {
  CHARGE_A,
  CHARGE_B,
  FakeAnnouncer,
  FakeBilling,
  FakeBusinesses,
  FakeConnect,
  FakeCostShare,
  FakeFees,
  FakeLedger,
  FakeMetrics,
  FakeRefunds,
  FakeScheduler,
  FakeSettlementStore,
  PAYER,
  T0,
  at,
  chargeRow,
  settlementRow,
  termsOf,
} from './settlement-fakes.js';

const TOKEN = 'a'.repeat(43);

function build() {
  const store = new FakeSettlementStore();
  const ledger = new FakeLedger();
  const billing = new FakeBilling();
  const businesses = new FakeBusinesses();
  const stripe = new FakeStripeGateway();
  const costShare = new FakeCostShare();
  const announcer = new FakeAnnouncer();
  const settlements = new SettlementService(
    store as never,
    new FakeConfigStore() as never,
    ledger as never,
    ledger as never,
    new FakeRefunds() as never,
    new FakeConnect() as never,
    billing as never,
    businesses as never,
    announcer as never,
    new FakeScheduler() as never,
    new FakeAudit() as never,
    new FakeMetrics() as never,
    new FakeFees() as never,
    stripe,
    costShare as never,
  );
  const service = new SettlementPayService(
    store as never,
    settlements,
    ledger as never,
    billing as never,
    businesses as never,
    stripe,
    costShare as never,
  );
  return { service, store, ledger, billing, businesses, stripe, costShare, announcer };
}

type World = ReturnType<typeof build>;

function asked(world: World, extra: Parameters<typeof chargeRow>[0] = {}) {
  world.store.put(settlementRow({ status: 'collecting' }));
  world.store.putCharge(
    chargeRow({
      status: 'action_required',
      payTokenHash: hashPayToken(TOKEN),
      payBy: at(48),
      ...extra,
    }),
  );
}

describe('reading the pay link', () => {
  it('shows the share with the event and venue, payable while asked and Stripe is up', async () => {
    const world = build();
    asked(world);
    world.costShare.terms = termsOf();
    world.businesses.venue();

    expect(await world.service.linkView(CHARGE_A, TOKEN)).toEqual({
      chargeId: CHARGE_A,
      eventTitle: 'Friday dinner',
      venueName: 'The Venue',
      eventStartsAt: at(24).toISOString(),
      currency: 'GBP',
      amount: 5_000,
      sharePct: 50,
      status: 'action_required',
      payBy: at(48).toISOString(),
      payable: true,
    });
  });

  it('keeps the page when the labels cannot be read, and there is no venue or start', async () => {
    const world = build();
    world.store.put(
      settlementRow({ status: 'collecting', venueBusinessId: null, eventStartsAt: null }),
    );
    world.store.putCharge(
      chargeRow({ status: 'paid', payTokenHash: hashPayToken(TOKEN), payBy: null }),
    );
    world.costShare.failTerms = true;

    expect(await world.service.linkView(CHARGE_A, TOKEN)).toMatchObject({
      eventTitle: null,
      venueName: null,
      eventStartsAt: null,
      payBy: null,
      payable: false,
    });
  });

  it('answers a venue that cannot be read as no name', async () => {
    const world = build();
    asked(world);
    world.businesses.fail = true;
    expect((await world.service.linkView(CHARGE_A, TOKEN)).venueName).toBeNull();
  });

  it('is the same 404 for a forged token, a real one under another charge, and a lost settlement', async () => {
    const world = build();
    asked(world);
    await expect(world.service.linkView(CHARGE_A, 'b'.repeat(43))).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(world.service.linkView(CHARGE_B, TOKEN)).rejects.toMatchObject({
      reason: 'not_found',
    });
    world.store.settlements.clear();
    await expect(world.service.linkView(CHARGE_A, TOKEN)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('opening an intent', () => {
  it('lets only the share’s own account pay in the app', async () => {
    const world = build();
    asked(world);
    await expect(world.service.intent(CHARGE_A, { userId: 'someone-else' })).rejects.toMatchObject({
      reason: 'not_found',
    });
    await world.store.patchCharge({}, CHARGE_A, { status: 'action_required' });
    world.store.charges.set(CHARGE_A, { ...world.store.charge(), payerUserId: null });
    await expect(world.service.intent(CHARGE_A, { userId: PAYER })).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses in the P53 order: paid, closed, not yet', async () => {
    const cases = [
      ['paid', 'already_paid'],
      ['partially_refunded', 'already_paid'],
      ['refunded', 'already_paid'],
      ['disputed', 'already_paid'],
      ['charged_back', 'already_paid'],
      ['unpaid', 'closed'],
      ['cancelled', 'closed'],
      ['scheduled', 'not_payable_yet'],
      ['processing', 'not_payable_yet'],
    ] as const;
    for (const [status, reason] of cases) {
      const world = build();
      asked(world, { status });
      // oxlint-disable-next-line no-await-in-loop -- one world per case.
      await expect(world.service.intent(CHARGE_A, { token: TOKEN })).rejects.toMatchObject({
        reason,
      });
    }
  });

  it('refuses while payments are not configured, and for a frozen account', async () => {
    const world = build();
    asked(world);
    world.stripe.configured = false;
    await expect(world.service.intent(CHARGE_A, { token: TOKEN })).rejects.toMatchObject({
      reason: 'not_configured',
    });

    const frozen = build();
    asked(frozen);
    frozen.billing.frozen.add(PAYER);
    await expect(frozen.service.intent(CHARGE_A, { userId: PAYER })).rejects.toMatchObject({
      reason: 'payments_frozen',
    });
  });

  it('records a pending row, cites it on the charge and opens an intent for the customer', async () => {
    const world = build();
    asked(world, { feeScheduleId: 'fee-row' });

    const result = await world.service.intent(CHARGE_A, { userId: PAYER }, T0);

    const txn = world.store.charge().transactionId;
    expect(result).toMatchObject({
      chargeId: CHARGE_A,
      transactionId: txn,
      amount: 5_000,
      status: 'requires_payment',
      clientSecret: expect.stringContaining('_secret_'),
    });
    expect(world.ledger.recorded[0]).toMatchObject({
      status: 'pending',
      feeScheduleId: 'fee-row',
      metadata: { confirm: 'client' },
    });
    const call = world.stripe.calls.find((entry) => entry.method === 'createPaymentIntent');
    expect(call?.args).toMatchObject({
      customerId: expect.stringMatching(/^cus_/u),
      metadata: { jeiger_user_id: PAYER, jeiger_confirm: 'client' },
    });
  });

  it('opens an intent with no customer for a payer without an account', async () => {
    const world = build();
    asked(world, { payerUserId: null });

    await world.service.intent(CHARGE_A, { token: TOKEN }, T0);

    const call = world.stripe.calls.find((entry) => entry.method === 'createPaymentIntent');
    expect(call?.args).not.toHaveProperty('customerId');
    expect(call?.args).toMatchObject({
      metadata: expect.not.objectContaining({ jeiger_user_id: expect.anything() }),
    });
  });

  it('cancels its row and refuses when the charge moved while the row was recorded', async () => {
    const world = build();
    asked(world);
    const lock = world.store.lockCharges.bind(world.store);
    world.store.lockCharges = async (manager: unknown, id: string) => {
      await world.store.patchCharge(manager, CHARGE_A, { status: 'unpaid' });
      return lock(manager, id);
    };

    await expect(world.service.intent(CHARGE_A, { token: TOKEN }, T0)).rejects.toMatchObject({
      reason: 'closed',
    });
    expect(world.ledger.advanced).toEqual([expect.objectContaining({ to: 'cancelled' })]);
  });

  it('refuses as closed when the moved charge cannot even be re-read', async () => {
    const world = build();
    asked(world);
    world.store.lockCharges = async () => [];
    const find = world.store.findCharge.bind(world.store);
    world.store.findCharge = async (id: string) =>
      world.ledger.advanced.length > 0 ? null : find(id);

    await expect(world.service.intent(CHARGE_A, { token: TOKEN }, T0)).rejects.toMatchObject({
      reason: 'closed',
    });
  });

  it('fails its row when Stripe could not open the intent', async () => {
    const world = build();
    asked(world);
    world.stripe.createPaymentIntent = async () => {
      throw new Error('stripe down');
    };

    await expect(world.service.intent(CHARGE_A, { token: TOKEN }, T0)).rejects.toThrow(
      'stripe down',
    );
    expect(world.ledger.advanced).toEqual([expect.objectContaining({ to: 'failed' })]);
  });
});

describe('reusing an open intent', () => {
  function withIntent(world: World, status: string, amount?: number, rowStatus = 'pending') {
    asked(world, { transactionId: 'link' });
    world.ledger.row({
      id: 'link',
      providerRef: 'pi_link',
      status: rowStatus as never,
    });
    world.stripe.paymentIntents.set('pi_link', {
      id: 'pi_link',
      status,
      clientSecret: 'pi_link_secret',
      ...(amount === undefined ? {} : { amount }),
    });
  }

  it('hands back the open intent’s secret rather than opening a second', async () => {
    const world = build();
    withIntent(world, 'requires_payment_method', 5_000);

    expect(await world.service.intent(CHARGE_A, { token: TOKEN }, T0)).toMatchObject({
      transactionId: 'link',
      status: 'requires_payment',
      clientSecret: 'pi_link_secret',
    });
    expect(world.ledger.recorded).toHaveLength(0);
  });

  it('reports a processing intent as processing', async () => {
    const world = build();
    withIntent(world, 'processing');
    expect(await world.service.intent(CHARGE_A, { token: TOKEN }, T0)).toMatchObject({
      status: 'processing',
    });
  });

  it('finishes a share whose intent already succeeded', async () => {
    const world = build();
    withIntent(world, 'succeeded', 5_000, 'requires_action');
    world.ledger.metadata.set('link', { settlement_charge_id: CHARGE_A, confirm: 'client' });

    expect(await world.service.intent(CHARGE_A, { token: TOKEN }, T0)).toMatchObject({
      status: 'succeeded',
      clientSecret: null,
    });
    expect(world.store.charge().status).toBe('paid');
  });

  it('opens a new intent when the old one is for another amount, closed or unreadable', async () => {
    const other = build();
    withIntent(other, 'requires_payment_method', 4_000);
    await other.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(other.ledger.recorded).toHaveLength(1);

    const closed = build();
    withIntent(closed, 'canceled');
    await closed.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(closed.ledger.recorded).toHaveLength(1);

    const unreadable = build();
    withIntent(unreadable, 'requires_payment_method');
    unreadable.stripe.paymentIntents.clear();
    await unreadable.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(unreadable.ledger.recorded).toHaveLength(1);
  });

  it('opens a new intent when the cited row is gone, has no intent, or is settled', async () => {
    const gone = build();
    asked(gone, { transactionId: 'missing' });
    await gone.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(gone.ledger.recorded).toHaveLength(1);

    const noRef = build();
    asked(noRef, { transactionId: 'link' });
    noRef.ledger.row({ id: 'link' });
    await noRef.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(noRef.ledger.recorded).toHaveLength(1);

    const settled = build();
    withIntent(settled, 'requires_payment_method', undefined, 'failed');
    await settled.service.intent(CHARGE_A, { token: TOKEN }, T0);
    expect(settled.ledger.recorded).toHaveLength(1);
  });
});
