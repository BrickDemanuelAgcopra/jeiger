/**
 * `GiftService` (P76 · `HOME-5`, `PAY-3`; ADR-084), driven one decision at a
 * time over an in-memory store: activation and its idempotence, the code
 * rotated on reveal, redemption scoped to its business, the payout and each
 * way it can fail without throwing, the sender's and the console's refunds,
 * breakage on every touch and in the sweep, and disputes.
 *
 * The rule the header states — **a settlement commits and the refusal is
 * raised afterwards** — is what the "expired" cases assert: the gift ends
 * `expired` *and* the caller is refused.
 */

import { describe, expect, it } from 'vitest';
import { formatRedeemCode, normalizeRedeemCode } from '@jeiger/contracts';

import {
  GiftRejectedError,
  GiftService,
  hashRedeemCode,
  termsOf,
} from '../../../../src/modules/commerce/gifts/gift.service.js';
import { FakeAudit, FakeConfigStore, FakeStripeGateway } from '../support/commerce-fakes.js';
import {
  AT,
  BUSINESS,
  CHARGE,
  FakeConnect,
  FakeGiftAnnouncer,
  FakeGiftLedger,
  FakeGiftStore,
  FakeRefunds,
  FRIEND,
  GIFT,
  SENDER,
  STAFF,
  giftRow,
} from './gift-fakes.js';

const DAY = 86_400_000;
const PAST = new Date(AT.getTime() - DAY);

class FakeTrust {
  readonly opened: Record<string, unknown>[] = [];
  fail = false;
  async open(input: Record<string, unknown>): Promise<void> {
    if (this.fail) throw new Error('trust down');
    this.opened.push(input);
  }
}

function harness(options: { trust?: FakeTrust | null; config?: FakeConfigStore } = {}) {
  const store = new FakeGiftStore();
  const config = options.config ?? new FakeConfigStore();
  const ledger = new FakeGiftLedger();
  const refunds = new FakeRefunds();
  const connect = new FakeConnect();
  const announcer = new FakeGiftAnnouncer();
  const audit = new FakeAudit();
  const stripe = new FakeStripeGateway();
  const trust = options.trust === undefined ? new FakeTrust() : options.trust;
  const service = new GiftService(
    store as never,
    config as never,
    ledger as never,
    refunds as never,
    connect as never,
    announcer.announcer as never,
    audit as never,
    stripe,
    (trust ?? undefined) as never,
  );
  return { service, store, config, ledger, refunds, connect, announcer, audit, stripe, trust };
}

/** A gift whose current code is `code` (canonical), as the store would hold it. */
function withCode(code: string, overrides: Parameters<typeof giftRow>[0] = {}) {
  return giftRow({ redeemCodeHash: hashRedeemCode(code), ...overrides });
}

const CODE = 'ABCD2345EFGH';

describe('termsOf', () => {
  it('reads the money columns as integers, and a missing one as zero', () => {
    expect(termsOf(giftRow())).toEqual({ price: 2500, giftFee: 150, commission: 250 });
    expect(
      termsOf(giftRow({ priceAmount: null, giftFeeAmount: null, commissionAmount: null } as never)),
    ).toEqual({ price: 0, giftFee: 0, commission: 0 });
  });
});

describe('GiftService.activate', () => {
  it('activates a pending gift with an expiry from config and tells the recipient its code', async () => {
    const { service, store, announcer } = harness({
      config: new FakeConfigStore({ 'gift.expiry_days': 10 }),
    });
    store.put(giftRow({ status: 'pending', expiresAt: null }));

    expect(await service.activate(CHARGE, AT)).toBe(true);

    const row = store.get(GIFT);
    expect(row?.status).toBe('active');
    expect(row?.expiresAt).toEqual(new Date(AT.getTime() + 10 * DAY));
    expect(row?.redeemCodeHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(store.reasons()).toEqual(['payment_succeeded']);
    expect(announcer.received).toHaveLength(1);
    const code = normalizeRedeemCode(announcer.received[0]?.code ?? '');
    expect(code).not.toBeNull();
    expect(hashRedeemCode(code ?? '')).toBe(row?.redeemCodeHash);
    expect(announcer.received[0]?.days).toBe(10);
  });

  it('does nothing for a gift that is not pending, or a charge with no gift', async () => {
    const { service, store, announcer } = harness();
    store.put(giftRow({ status: 'active' }));

    expect(await service.activate(CHARGE, AT)).toBe(false);
    expect(await service.activate('no-such-charge', AT)).toBe(false);
    expect(store.transitions).toHaveLength(0);
    expect(announcer.received).toHaveLength(0);
  });

  it('resolves the expiry for a gift with no region', async () => {
    const { service, store } = harness();
    store.put(giftRow({ status: 'pending', region: null }));

    expect(await service.activate(CHARGE, AT)).toBe(true);
    expect(store.get(GIFT)?.expiresAt).toEqual(new Date(AT.getTime() + 90 * DAY));
  });
});

describe('GiftService.paymentFailed and abandon', () => {
  it('cancels a pending gift when its payment fails, once', async () => {
    const { service, store } = harness();
    store.put(giftRow({ status: 'pending' }));

    expect(await service.paymentFailed(CHARGE, AT)).toBe(true);
    expect(await service.paymentFailed(CHARGE, AT)).toBe(false);
    expect(await service.paymentFailed('unknown', AT)).toBe(false);
    expect(store.get(GIFT)?.status).toBe('cancelled');
    expect(store.reasons()).toEqual(['payment_failed']);
  });

  it('abandons a pending gift whose checkout failed and ignores anything else', async () => {
    const { service, store } = harness();
    store.put(giftRow({ status: 'pending' }));

    await service.abandon(GIFT, AT);
    await service.abandon(GIFT, AT);
    await service.abandon('missing', AT);

    expect(store.get(GIFT)?.status).toBe('cancelled');
    expect(store.reasons()).toEqual(['checkout_failed']);
  });
});

describe('GiftService.revealCode', () => {
  it('rotates the code: the new one is stored, the old one no longer matches', async () => {
    const { service, store } = harness();
    store.put(withCode(CODE));

    const revealed = await service.revealCode(GIFT, FRIEND, AT);

    const canonical = normalizeRedeemCode(revealed.code) ?? '';
    expect(revealed.code).toBe(formatRedeemCode(canonical));
    expect(store.get(GIFT)?.redeemCodeHash).toBe(hashRedeemCode(canonical));
    expect(store.get(GIFT)?.redeemCodeHash).not.toBe(hashRedeemCode(CODE));
    expect(revealed.expiresAt).toEqual(giftRow().expiresAt);
  });

  it('answers the current instant when the gift has no expiry', async () => {
    const { service, store } = harness();
    store.put(giftRow({ expiresAt: null }));

    expect((await service.revealCode(GIFT, FRIEND, AT)).expiresAt).toEqual(AT);
  });

  it('is a 404 for somebody else, a missing gift, or a gift never sent', async () => {
    const { service, store } = harness();
    store.put(giftRow({ status: 'pending' }));

    for (const [id, user] of [
      [GIFT, SENDER],
      ['missing', FRIEND],
      [GIFT, FRIEND],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- sequential cases on one store.
      await expect(service.revealCode(id, user, AT)).rejects.toMatchObject({ reason: 'not_found' });
    }
    store.put(giftRow({ status: 'cancelled' }));
    await expect(service.revealCode(GIFT, FRIEND, AT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses a redeemed, disputed, refunded or expired gift with its own reason', async () => {
    const cases = [
      ['redeemed', 'already_redeemed'],
      ['disputed', 'on_hold'],
      ['refunded', 'not_redeemable'],
      ['charged_back', 'not_redeemable'],
      ['expired', 'expired'],
    ] as const;
    for (const [status, reason] of cases) {
      const { service, store } = harness();
      store.put(giftRow({ status }));
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      await expect(service.revealCode(GIFT, FRIEND, AT)).rejects.toMatchObject({ reason });
    }
  });

  it('settles an overdue gift, refunds the sender and then refuses as expired', async () => {
    const { service, store, refunds, announcer } = harness();
    store.put(giftRow({ expiresAt: PAST }));

    await expect(service.revealCode(GIFT, FRIEND, AT)).rejects.toMatchObject({ reason: 'expired' });

    expect(store.get(GIFT)?.status).toBe('expired');
    expect(store.reasons()).toEqual(['breakage_refund']);
    expect(refunds.issued).toEqual([
      expect.objectContaining({
        transactionId: CHARGE,
        amount: 2650,
        actorId: null,
        surface: 'system',
        idempotencyKey: `gift-refund:${GIFT}`,
      }),
    ]);
    expect(store.get(GIFT)?.refundTransactionId).toBe('refund-1');
    expect(announcer.changes()).toEqual(['expired']);
  });
});

describe('GiftService.redeem', () => {
  it('redeems a code at its business, pays the business and announces it', async () => {
    const { service, store, ledger, stripe, announcer } = harness();
    store.put(withCode(CODE));

    const redeemed = await service.redeem({
      businessId: BUSINESS,
      code: formatRedeemCode(CODE).toLowerCase(),
      actorId: STAFF,
      now: AT,
    });

    expect(redeemed.status).toBe('redeemed');
    expect(redeemed.payoutStatus).toBe('paid');
    expect(store.transitions[0]).toMatchObject({
      to: 'redeemed',
      actor: { type: 'business', id: STAFF },
    });
    expect(ledger.recorded[0]).toMatchObject({
      type: 'payout',
      payeeId: BUSINESS,
      amount: 2500,
      feeAmount: 250,
      stream: 'commission_gift',
      metadata: { transfer_amount: '2250' },
    });
    expect(stripe.transfers.size).toBe(1);
    expect([...stripe.transfers.values()][0]).toMatchObject({
      amount: 2250,
      destination: 'acct_bakery',
    });
    expect(ledger.advanced).toEqual([
      { id: 'txn-1', status: 'succeeded', ref: [...stripe.transfers.keys()][0] },
    ]);
    expect(announcer.redeemed).toEqual([expect.objectContaining({ actorId: STAFF })]);
  });

  it('is a 404 for a malformed code, an unknown one, or another business’s gift', async () => {
    const { service, store } = harness();
    store.put(withCode(CODE));

    await expect(
      service.redeem({ businessId: BUSINESS, code: 'nope', actorId: STAFF, now: AT }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      service.redeem({ businessId: BUSINESS, code: 'ZZZZ2345EFGH', actorId: STAFF, now: AT }),
    ).rejects.toMatchObject({ reason: 'not_found' });
    await expect(
      service.redeem({ businessId: 'another', code: CODE, actorId: STAFF, now: AT }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a code already redeemed', async () => {
    const { service, store } = harness();
    store.put(withCode(CODE, { status: 'redeemed', payoutStatus: 'paid' }));

    await expect(
      service.redeem({ businessId: BUSINESS, code: CODE, actorId: STAFF }),
    ).rejects.toBeInstanceOf(GiftRejectedError);
  });

  it('settles an overdue code under the retain policy and refuses it', async () => {
    const { service, store, refunds } = harness({
      config: new FakeConfigStore({ 'gift.breakage_policy': 'retain' }),
    });
    store.put(withCode(CODE, { expiresAt: PAST }));

    await expect(
      service.redeem({ businessId: BUSINESS, code: CODE, actorId: STAFF, now: AT }),
    ).rejects.toMatchObject({ reason: 'expired' });

    expect(store.get(GIFT)?.status).toBe('expired');
    expect(store.get(GIFT)?.breakageAmount).toBe('2650');
    expect(store.reasons()).toEqual(['breakage_retain']);
    expect(refunds.issued).toHaveLength(0);
  });
});

describe('GiftService.payout', () => {
  it('does nothing for a missing gift, one not redeemed, or one already paid', async () => {
    const { service, store, ledger } = harness();
    await service.payout('missing');
    store.put(giftRow({ status: 'active' }));
    await service.payout(GIFT);
    store.put(giftRow({ status: 'redeemed', payoutStatus: 'paid' }));
    await service.payout(GIFT);

    expect(ledger.recorded).toHaveLength(0);
  });

  it('marks a payout paid without a transfer when the commission took the whole price', async () => {
    const { service, store, ledger, stripe } = harness();
    store.put(giftRow({ status: 'redeemed', commissionAmount: '2500' }));

    await service.payout(GIFT);

    expect(ledger.advanced).toEqual([{ id: 'txn-1', status: 'succeeded' }]);
    expect(store.get(GIFT)?.payoutStatus).toBe('paid');
    expect(stripe.countOf('createTransfer')).toBe(0);
  });

  it('reuses the recorded payout row on a retry', async () => {
    const { service, store, ledger } = harness();
    store.put(
      giftRow({ status: 'redeemed', payoutStatus: 'failed', payoutTransactionId: 'txn-9' }),
    );

    await service.payout(GIFT);

    expect(ledger.recorded).toHaveLength(0);
    expect(ledger.advanced[0]).toMatchObject({ id: 'txn-9', status: 'succeeded' });
    expect(store.get(GIFT)?.payoutStatus).toBe('paid');
  });

  it('fails the payout when the business has no account, payouts are off, or Stripe is unconfigured', async () => {
    const setups: ((h: ReturnType<typeof harness>) => void)[] = [
      (h) => {
        h.connect.account = null;
      },
      (h) => {
        h.connect.account = { stripeAccountId: 'acct_x', payoutsEnabled: false };
      },
      (h) => {
        h.stripe.configured = false;
      },
    ];
    for (const setup of setups) {
      const h = harness();
      setup(h);
      h.store.put(giftRow({ status: 'redeemed', payoutStatus: 'pending' }));
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      await h.service.payout(GIFT);
      expect(h.store.get(GIFT)?.payoutStatus).toBe('failed');
      expect(h.stripe.countOf('createTransfer')).toBe(0);
    }
  });

  it('fails the payout, without throwing, when Stripe refuses the transfer', async () => {
    const { service, store, stripe } = harness();
    stripe.failNextTransfer();
    store.put(giftRow({ status: 'redeemed', payoutStatus: 'pending' }));

    await expect(service.payout(GIFT)).resolves.toBeUndefined();
    expect(store.get(GIFT)?.payoutStatus).toBe('failed');
  });

  it('swallows a non-Error failure and a failure to record the outcome', async () => {
    const { service, store, ledger } = harness();
    store.put(giftRow({ status: 'redeemed', payoutStatus: 'pending' }));
    ledger.record = async () => {
      throw 'not an error';
    };
    store.failPatch = true;

    await expect(service.payout(GIFT)).resolves.toBeUndefined();
  });
});

describe('GiftService.retryPayout', () => {
  it('retries a failed payout and audits before and after', async () => {
    const { service, store, audit } = harness();
    store.put(giftRow({ status: 'redeemed', payoutStatus: 'failed' }));

    const after = await service.retryPayout(GIFT, STAFF);

    expect(after.payoutStatus).toBe('paid');
    expect(audit.records).toEqual([
      expect.objectContaining({
        action: 'gift.payout_retry',
        actorId: STAFF,
        before: { payoutStatus: 'failed' },
        after: { payoutStatus: 'paid', payoutTransactionId: 'txn-1' },
      }),
    ]);
  });

  it('is a 404 for a missing gift and refuses one with nothing to retry', async () => {
    const { service, store } = harness();
    await expect(service.retryPayout('missing', STAFF)).rejects.toMatchObject({
      reason: 'not_found',
    });
    store.put(giftRow({ status: 'active' }));
    await expect(service.retryPayout(GIFT, STAFF)).rejects.toMatchObject({
      reason: 'not_refundable',
    });
    store.put(giftRow({ status: 'redeemed', payoutStatus: 'paid' }));
    await expect(service.retryPayout(GIFT, STAFF)).rejects.toMatchObject({
      reason: 'not_refundable',
    });
  });
});

describe('GiftService.cancelBySender', () => {
  it('refunds an active gift to its sender, fee included by default', async () => {
    const { service, store, refunds, announcer } = harness();
    store.put(giftRow());

    const cancelled = await service.cancelBySender(GIFT, SENDER, AT);

    expect(cancelled.status).toBe('refunded');
    expect(cancelled.refundTransactionId).toBe('refund-1');
    expect(refunds.issued[0]).toMatchObject({ amount: 2650, actorId: null });
    expect(store.transitions[0]).toMatchObject({
      reason: 'sender_cancelled',
      actor: { type: 'user', id: SENDER },
    });
    expect(announcer.changes()).toEqual(['cancelled']);
  });

  it('keeps the gift fee when the region says so', async () => {
    const { service, store, refunds } = harness({
      config: new FakeConfigStore({
        'gift.refund_rules': { senderMayCancel: true, refundGiftFee: false },
      }),
    });
    store.put(giftRow());

    await service.cancelBySender(GIFT, SENDER, AT);
    expect(refunds.issued[0]).toMatchObject({ amount: 2500 });
  });

  it('is a 404 for somebody else’s gift and refuses where cancelling is switched off', async () => {
    const { service, store, config } = harness();
    store.put(giftRow());
    await expect(service.cancelBySender(GIFT, FRIEND, AT)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.cancelBySender('missing', SENDER, AT)).rejects.toMatchObject({
      reason: 'not_found',
    });

    config.set('gift.refund_rules', { senderMayCancel: false, refundGiftFee: true });
    await expect(service.cancelBySender(GIFT, SENDER, AT)).rejects.toMatchObject({
      reason: 'cancel_not_allowed',
    });
  });

  it('refuses a gift that is no longer active', async () => {
    const { service, store } = harness();
    store.put(giftRow({ status: 'redeemed' }));

    await expect(service.cancelBySender(GIFT, SENDER, AT)).rejects.toMatchObject({
      reason: 'not_cancellable',
    });
  });

  it('settles an overdue gift before refusing the cancel as expired', async () => {
    const { service, store } = harness();
    store.put(giftRow({ expiresAt: PAST }));

    await expect(service.cancelBySender(GIFT, SENDER, AT)).rejects.toMatchObject({
      reason: 'expired',
    });
    expect(store.get(GIFT)?.status).toBe('expired');
  });

  it('closes the gift even when the refund fails, leaving it for the console', async () => {
    const { service, store, refunds } = harness();
    refunds.fail = true;
    store.put(giftRow());

    const cancelled = await service.cancelBySender(GIFT, SENDER, AT);
    expect(cancelled.status).toBe('refunded');
    expect(cancelled.refundTransactionId).toBeNull();
  });

  it('refunds nothing for a gift that never had a charge', async () => {
    const { service, store, refunds } = harness();
    store.put(giftRow({ transactionId: null }));

    await service.cancelBySender(GIFT, SENDER, AT);
    expect(refunds.issued).toHaveLength(0);
  });
});

describe('GiftService.refundByAdmin', () => {
  it('closes and refunds an active gift in full, audited in the decision', async () => {
    const { service, store, refunds, audit, announcer } = harness({
      config: new FakeConfigStore({
        'gift.refund_rules': { senderMayCancel: true, refundGiftFee: false },
      }),
    });
    store.put(giftRow());

    const refunded = await service.refundByAdmin(GIFT, STAFF, AT);

    expect(refunded.status).toBe('refunded');
    expect(refunds.issued[0]).toMatchObject({ amount: 2650, actorId: STAFF, surface: 'admin' });
    expect(audit.records[0]).toMatchObject({ action: 'gift.refund', actorId: STAFF });
    expect(announcer.changed[0]).toMatchObject({
      change: 'refunded',
      actor: { type: 'admin', id: STAFF },
    });
  });

  it('retries the refund of a closed gift whose refund never went through', async () => {
    const { service, store, refunds, announcer } = harness();
    store.put(giftRow({ status: 'refunded' }));

    const retried = await service.refundByAdmin(GIFT, STAFF, AT);

    expect(retried.refundTransactionId).toBe('refund-1');
    expect(refunds.issued).toHaveLength(1);
    expect(announcer.changed).toHaveLength(0);
  });

  it('retries an expired gift that kept no breakage and was never refunded', async () => {
    const { service, store, refunds } = harness();
    store.put(giftRow({ status: 'expired', breakageAmount: '0' }));

    await service.refundByAdmin(GIFT, STAFF, AT);
    expect(refunds.issued).toHaveLength(1);
  });

  it('refuses an expired gift whose breakage was kept, a redeemed one, or one already refunded', async () => {
    for (const overrides of [
      { status: 'expired' as const, breakageAmount: '2650' },
      { status: 'redeemed' as const },
      { status: 'refunded' as const, refundTransactionId: 'refund-0' },
      { status: 'refunded' as const, transactionId: null },
    ]) {
      const { service, store } = harness();
      store.put(giftRow(overrides));
      // oxlint-disable-next-line no-await-in-loop -- one harness per case.
      await expect(service.refundByAdmin(GIFT, STAFF, AT)).rejects.toMatchObject({
        reason: 'not_refundable',
      });
    }
  });

  it('retries an expired gift whose breakage column reads as nothing', async () => {
    const { service, store, refunds } = harness();
    store.put(giftRow({ status: 'expired', breakageAmount: null } as never));

    await service.refundByAdmin(GIFT, STAFF, AT);
    expect(refunds.issued).toHaveLength(1);
  });

  it('is a 404 for a gift that does not exist', async () => {
    const { service } = harness();
    await expect(service.refundByAdmin('missing', STAFF, AT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('settles an overdue gift instead: the breakage refund is the refund', async () => {
    const { service, store, refunds } = harness();
    store.put(giftRow({ expiresAt: PAST }));

    const settled = await service.refundByAdmin(GIFT, STAFF, AT);

    expect(settled.status).toBe('expired');
    expect(refunds.issued).toHaveLength(1);
    expect(refunds.issued[0]).toMatchObject({ actorId: null });
  });

  it('refunds an overdue gift under retain policy on the console’s word', async () => {
    const { service, store, refunds } = harness({
      config: new FakeConfigStore({ 'gift.breakage_policy': 'retain' }),
    });
    store.put(giftRow({ expiresAt: PAST }));

    const settled = await service.refundByAdmin(GIFT, STAFF, AT);
    expect(settled.status).toBe('expired');
    expect(refunds.issued).toHaveLength(0);
  });
});

describe('GiftService.settleDue', () => {
  it('settles each overdue gift and skips ids that vanished or are not overdue', async () => {
    const { service, store, announcer } = harness();
    store.put(giftRow({ expiresAt: PAST }));
    store.put(giftRow({ id: 'fresh', transactionId: 'c2' }));
    store.due = [GIFT, 'fresh', 'vanished'];

    expect(await service.settleDue(AT, 10)).toBe(1);
    expect(store.get(GIFT)?.status).toBe('expired');
    expect(store.get('fresh')?.status).toBe('active');
    expect(announcer.changes()).toEqual(['expired']);
  });
});

describe('GiftService disputes', () => {
  it('holds an active gift, tells the recipient and files with Trust & Safety', async () => {
    const { service, store, announcer, trust } = harness();
    store.put(giftRow());

    await service.disputeOpened(CHARGE, 'dp_1');

    expect(store.get(GIFT)?.status).toBe('disputed');
    expect(announcer.changes()).toEqual(['disputed']);
    expect(trust?.opened).toEqual([
      expect.objectContaining({
        entityType: 'gift',
        entityId: GIFT,
        reason: 'payment_dispute',
        detector: 'commerce.gift_dispute',
      }),
    ]);
  });

  it('files a redeemed gift without moving it or telling anybody', async () => {
    const { service, store, announcer, trust } = harness();
    store.put(giftRow({ status: 'redeemed' }));

    await service.disputeOpened(CHARGE, 'dp_1');

    expect(store.transitions).toHaveLength(0);
    expect(announcer.changed).toHaveLength(0);
    expect(trust?.opened).toHaveLength(1);
  });

  it('does nothing for a charge with no gift', async () => {
    const { service, trust } = harness();
    await service.disputeOpened('unknown', 'dp_1');
    expect(trust?.opened).toHaveLength(0);
  });

  it('survives Trust & Safety being absent or failing', async () => {
    const absent = harness({ trust: null });
    absent.store.put(giftRow());
    await expect(absent.service.disputeOpened(CHARGE, 'dp_1')).resolves.toBeUndefined();

    const failing = harness();
    if (failing.trust !== null) failing.trust.fail = true;
    failing.store.put(giftRow());
    await expect(failing.service.disputeOpened(CHARGE, 'dp_1')).resolves.toBeUndefined();
    expect(failing.store.get(GIFT)?.status).toBe('disputed');

    const opaque = harness();
    if (opaque.trust !== null) {
      opaque.trust.open = async () => {
        throw 'opaque';
      };
    }
    opaque.store.put(giftRow({ status: 'redeemed' }));
    await expect(opaque.service.disputeOpened(CHARGE, 'dp_1')).resolves.toBeUndefined();

    const throwing = harness();
    throwing.config.get = async () => {
      throw 'no config';
    };
    throwing.store.put(giftRow({ status: 'redeemed' }));
    await expect(throwing.service.disputeOpened(CHARGE, 'dp_1')).resolves.toBeUndefined();
  });

  it('reinstates a held gift when the dispute is won and ends it when lost', async () => {
    const won = harness();
    won.store.put(giftRow({ status: 'disputed' }));
    await won.service.disputeClosed(CHARGE, true);
    expect(won.store.get(GIFT)?.status).toBe('active');
    expect(won.store.get(GIFT)?.closedAt).toBeNull();
    expect(won.announcer.changes()).toEqual(['reinstated']);

    const lost = harness();
    lost.store.put(giftRow({ status: 'disputed' }));
    await lost.service.disputeClosed(CHARGE, false);
    expect(lost.store.get(GIFT)?.status).toBe('charged_back');
    expect(lost.store.get(GIFT)?.closedAt).toBeInstanceOf(Date);
    expect(lost.announcer.changes()).toEqual(['charged_back']);
  });

  it('ignores a closed dispute on a gift that was not held', async () => {
    const { service, store, announcer } = harness();
    store.put(giftRow({ status: 'redeemed' }));

    await service.disputeClosed(CHARGE, true);
    await service.disputeClosed('unknown', false);

    expect(store.transitions).toHaveLength(0);
    expect(announcer.changed).toHaveLength(0);
  });
});
