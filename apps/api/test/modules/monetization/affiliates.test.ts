/**
 * TASK-106c · the affiliate program's edges with fakes: the gift's "undone"
 * rule, the controllers' refusal statuses, the click route's sign-in claim and
 * its impersonation guard, the listener, and an event with no gift. The
 * attribution rule is the contracts suite's; the tables, the fee engine and
 * the races are `affiliates.integration.test.ts`'s.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { GiftRow } from '../../../src/modules/commerce/gifts/gift.entity.js';
import { giftFactsOf } from '../../../src/modules/commerce/gifts/gift-facts.provider.js';
import { AffiliateClicksController } from '../../../src/modules/monetization/affiliates/affiliate-clicks.controller.js';
import type { AffiliateClicksService } from '../../../src/modules/monetization/affiliates/affiliate-clicks.service.js';
import {
  AffiliateConversionsService,
  type GiftReconciliation,
} from '../../../src/modules/monetization/affiliates/affiliate-conversions.service.js';
import { AffiliateGiftsListener } from '../../../src/modules/monetization/affiliates/affiliate-gifts.listener.js';
import { parse, run } from '../../../src/modules/monetization/affiliates/affiliates.http.js';
import {
  AffiliateRejectedError,
  type AffiliateRejection,
} from '../../../src/modules/monetization/affiliates/affiliates.types.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { AffiliateClickInputSchema } from '@jeiger/contracts';

function giftRow(overrides: Partial<GiftRow> = {}): GiftRow {
  return {
    id: 'gift-1',
    productId: 'product-1',
    businessId: 'business-1',
    productName: 'Cake',
    businessName: 'Bakery',
    senderId: 'buyer-1',
    recipientKind: 'user',
    recipientUserId: 'friend-1',
    recipientEmailEncrypted: null,
    recipientEmailIndex: null,
    recipientPhoneEncrypted: null,
    recipientPhoneIndex: null,
    collectionId: null,
    collectionItemId: null,
    currency: 'CAD',
    region: 'CA',
    priceAmount: '12000',
    giftFeeAmount: '300',
    commissionAmount: '1200',
    commissionFeeScheduleId: null,
    breakageAmount: '0',
    status: 'active',
    payoutStatus: 'none',
    redeemCodeHash: null,
    codeIssuedAt: null,
    expiresAt: null,
    transactionId: 'tx-1',
    payoutTransactionId: null,
    refundTransactionId: null,
    activatedAt: new Date('2026-10-01T12:00:00Z'),
    redeemedAt: null,
    redeemedBy: null,
    closedAt: null,
    createdAt: new Date('2026-10-01T11:59:00Z'),
    updatedAt: new Date('2026-10-01T12:00:00Z'),
    ...overrides,
  } as GiftRow;
}

function principal(overrides: Partial<Principal> = {}): Principal {
  return { id: 'buyer-1', impersonatedBy: null, ...overrides } as Principal;
}

const statusOf = async (reason: AffiliateRejection): Promise<unknown> =>
  run(async () => {
    throw new AffiliateRejectedError(reason, reason);
  }).catch((error: unknown) => error);

function controller() {
  const service = {
    click: vi.fn(async () => ({
      clickId: 'click-1',
      targetKind: 'product',
      targetId: 'product-1',
      expiresAt: '2026-10-31T00:00:00.000Z',
    })),
    claim: vi.fn(async () => undefined),
  };
  return {
    service,
    route: new AffiliateClicksController(service as unknown as AffiliateClicksService),
  };
}

const body = { code: 'ABCDEFGH23', surface: 'web' as const };

function envelope(payload: Record<string, unknown>): DomainEventEnvelope {
  return {
    id: 'event-1',
    version: 1,
    name: 'gift.updated',
    occurredAt: '2026-10-01T12:00:00.000Z',
    actor: { type: 'system' },
    subject: { type: 'gift', id: 'gift-1' },
    payload,
  } as DomainEventEnvelope;
}

describe('GIFT_FACTS', () => {
  it('reports the product price, the sender and when it was paid', () => {
    expect(giftFactsOf(giftRow())).toEqual({
      giftId: 'gift-1',
      productId: 'product-1',
      businessId: 'business-1',
      buyerUserId: 'buyer-1',
      amountMinor: 12_000,
      currency: 'CAD',
      region: 'CA',
      status: 'active',
      paidAt: new Date('2026-10-01T12:00:00Z'),
      moneyReturned: false,
    });
  });

  it('calls a purchase undone when refunded, charged back or refunded at expiry — not when kept', () => {
    const undone = (overrides: Partial<GiftRow>) => giftFactsOf(giftRow(overrides)).moneyReturned;
    expect(undone({ status: 'refunded' })).toBe(true);
    expect(undone({ status: 'charged_back' })).toBe(true);
    expect(undone({ status: 'expired', breakageAmount: '0' })).toBe(true);
    expect(undone({ status: 'expired', breakageAmount: '12000' })).toBe(false);
    expect(undone({ status: 'redeemed' })).toBe(false);
    expect(undone({ status: 'disputed' })).toBe(false);
  });
});

describe('the controllers’ statuses', () => {
  it('maps every refusal to the status it is', async () => {
    expect(await statusOf('not_found')).toBeInstanceOf(NotFoundException);
    expect(await statusOf('unknown_code')).toBeInstanceOf(NotFoundException);
    expect(await statusOf('invalid')).toBeInstanceOf(BadRequestException);
    expect(await statusOf('unknown_target')).toBeInstanceOf(BadRequestException);
    expect(await statusOf('switched_off')).toBeInstanceOf(ForbiddenException);
    for (const reason of [
      'invalid_transition',
      'already_partner',
      'not_linking',
      'not_active',
      'own_target',
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one refusal at a time
      expect(await statusOf(reason)).toBeInstanceOf(ConflictException);
    }
    const flag = (await statusOf('switched_off')) as ForbiddenException;
    expect(flag.getResponse()).toMatchObject({ reason: 'flag' });
  });

  it('lets anything else through untouched, and parses only what was sent', async () => {
    const boom = new Error('boom');
    await expect(run(async () => Promise.reject(boom))).rejects.toBe(boom);
    expect(
      parse(AffiliateClickInputSchema, { code: 'ABC', surface: 'web', extra: undefined }),
    ).toEqual({
      code: 'ABC',
      surface: 'web',
    });
    expect(() => parse(AffiliateClickInputSchema, { code: 'ABC', surface: 'tv' })).toThrow(
      BadRequestException,
    );
  });
});

describe('the click route', () => {
  it('claims for a signed-in visitor straight away, and for nobody else', async () => {
    const { service, route } = controller();
    await route.click({ ip: '203.0.113.1', headers: {}, user: principal() }, body);
    expect(service.claim).toHaveBeenCalledWith('click-1', 'buyer-1');
    await route.click({ ip: '203.0.113.1', headers: {} }, body);
    expect(service.claim).toHaveBeenCalledTimes(1);
    expect(service.click).toHaveBeenLastCalledWith(body, { ip: '203.0.113.1' });
  });

  it('never claims while an administrator acts as somebody', async () => {
    const { service, route } = controller();
    const acting = principal({ impersonatedBy: 'admin-1' });
    await route.click({ ip: '203.0.113.1', headers: {}, user: acting }, body);
    await route.claim(acting, { clickId: 'click-1' });
    expect(service.claim).not.toHaveBeenCalled();
    await route.claim(principal(), { clickId: 'click-1' });
    expect(service.claim).toHaveBeenCalledWith('click-1', 'buyer-1');
  });
});

describe('gift.updated', () => {
  it('ignores an event that names no gift, without asking anybody', async () => {
    const service = new AffiliateConversionsService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { factsOf: vi.fn() },
    );
    expect(await service.onGiftEvent(envelope({ change: 'sent' }))).toEqual({
      outcome: 'ignored',
      why: 'unknown_gift',
    });
  });

  it('hands each event to the decider and returns its answer', async () => {
    const answers: GiftReconciliation[] = [
      { outcome: 'attributed', conversionId: 'conversion-1' },
      { outcome: 'ignored', why: 'no_click' },
      { outcome: 'ignored', why: 'already_recorded' },
    ];
    const onGiftEvent = vi.fn(async () => answers.shift() as GiftReconciliation);
    const listener = new AffiliateGiftsListener({
      onGiftEvent,
    } as unknown as AffiliateConversionsService);
    const event = envelope({ giftId: 'gift-1', change: 'sent' });
    expect(await listener.onGift(event)).toEqual({
      outcome: 'attributed',
      conversionId: 'conversion-1',
    });
    expect(await listener.onGift(event)).toEqual({ outcome: 'ignored', why: 'no_click' });
    expect(await listener.onGift(event)).toEqual({ outcome: 'ignored', why: 'already_recorded' });
    expect(onGiftEvent).toHaveBeenCalledTimes(3);
  });
});
