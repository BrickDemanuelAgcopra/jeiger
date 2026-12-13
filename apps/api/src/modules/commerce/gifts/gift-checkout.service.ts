/**
 * Buying a gift (P76 · `HOME-5` "send product to user/email/phone; pay via
 * Stripe", `COL-2` "Gift this from a shared Wishlist", `MON-1`/`MON-2` "gift
 * fees"; PDD §13 "PaymentIntent with gift fee → `gifts` row"; ADR-084).
 *
 * The consumable-pack order (`ConsumablePurchaseService`), each step the
 * cheapest thing that can still refuse:
 *
 * 1. a frozen account or an unconfigured deployment refuses first;
 * 2. the **quote**: the product must be live, priced and in stock — and a
 *    product sold in variants is quoted **as one of them** (TASK-294): the
 *    `variantId` is required (`variant_required`), must be an active, available
 *    combination of that product (`variant_unavailable`), and its price is read
 *    here through `ProductService.saleVariant`, never taken from the client —, and the
 *    gift fee resolves through `FEE_ENGINE` on stream `gift_fee` for the
 *    sender's region — so a GB row and a global row price the same product
 *    differently, which is `MON-1`'s regional resolution. The commission
 *    (`commission_gift`) resolves the same way and is **stored on the gift**:
 *    the terms the business was sold on do not move with a later fee edit;
 * 3. the business must hold a **payout account with payouts enabled** —
 *    otherwise the money would be taken for a business that cannot be paid,
 *    and every one of those gifts would end as a refund (PRD §12 q462);
 * 4. the **recipient**: an account (it must exist — it has a profile name —
 *    and must not be the sender or blocked either way), a sealed address or
 *    number (`CONTACT_VAULT`), or a wishlist's owner (`WISHLIST_GIFTS`, which
 *    also proves the item is that product);
 * 5. under the sender's advisory lock, `gift.limits` is counted and the
 *    gift written `pending` with its terms;
 * 6. the ledger row is recorded **`pending` before Stripe** (the `LEDGER`
 *    rule), type `gift`, stream `gift_fee`, `fee_amount` the gift fee, the
 *    `fee_schedule` row cited; then the PaymentIntent for price + fee with
 *    the platform's `Idempotency-Key` passed through, cited on the row;
 * 7. the gift is **activated only when the money has arrived** —
 *    synchronously for a saved card with no 3-D Secure, otherwise on
 *    `payment_intent.succeeded` (`GiftService.activate`, idempotent).
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  giftChargeFor,
  stockGiftable,
  type CommerceSurface,
  type CurrencyCode,
  type GiftCreateRequest,
  type GiftPurchaseResult,
  type GiftQuote,
  type GiftRecipientKind,
} from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import { ProductService } from '../../business/products/product.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import {
  WISHLIST_GIFTS,
  type WishlistGiftsPort,
} from '../../content/collections/wishlist-gifts.port.js';
import { CONTACT_VAULT, type ContactVault } from '../../identity/crypto/contact-vault.port.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  FEE_ENGINE,
  FeeCurrencyMismatchError,
  type FeeEnginePort,
} from '../../monetization/fees/fee.port.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../../social/blocks/social-graph.port.js';
import { BillingService } from '../billing/billing.service.js';
import { ConnectService } from '../connect/connect.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { GiftRejectedError, GiftService } from './gift.service.js';
import { GiftStore, type NewGift } from './gift.store.js';

const DAY_MS = 86_400_000;

/** What a quote needs beyond what it shows: the commission and the fee rows. */
interface PricedQuote {
  readonly quote: GiftQuote;
  readonly commission: number;
  readonly commissionFeeScheduleId: string | null;
  readonly giftFeeScheduleId: string | null;
}

/** The recipient, resolved into the columns a gift stores. */
type ResolvedRecipient = Pick<
  NewGift,
  | 'recipientKind'
  | 'recipientUserId'
  | 'recipientEmail'
  | 'recipientPhone'
  | 'collectionId'
  | 'collectionItemId'
>;

@Injectable()
export class GiftCheckoutService {
  constructor(
    private readonly products: ProductService,
    private readonly businesses: BusinessService,
    private readonly billing: BillingService,
    private readonly ledger: LedgerService,
    private readonly connect: ConnectService,
    private readonly config: ConfigStore,
    private readonly store: GiftStore,
    private readonly gifts: GiftService,
    @Inject(FEE_ENGINE) private readonly fees: FeeEnginePort,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(CONTACT_VAULT) private readonly vault: ContactVault,
    @Inject(WISHLIST_GIFTS) private readonly wishlists: WishlistGiftsPort,
    @Inject(SOCIAL_GRAPH) private readonly graph: SocialGraph,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  /** `GET /gifts/quote` — what the sheet shows before anything is charged. */
  async quote(
    productId: string,
    region: string | undefined,
    variantId?: string | null,
  ): Promise<GiftQuote> {
    return (await this.price(productId, region, variantId)).quote;
  }

  async purchase(args: {
    readonly principal: Principal;
    readonly request: GiftCreateRequest;
    readonly region?: string | undefined;
    readonly surface?: CommerceSurface | undefined;
    readonly idempotencyKey?: string | undefined;
    readonly now?: Date | undefined;
  }): Promise<GiftPurchaseResult> {
    const { principal, request, region } = args;
    const now = args.now ?? new Date();

    // 1.
    await this.billing.assertNotFrozen(principal.id);
    this.billing.assertConfigured();

    // 2 – 4. The recipient first where it names the product (a wishlist).
    const { wishedVariantId, ...recipient } = await this.recipient(principal, request);
    // TASK-294: a wishlist gift is the combination the owner wished for, unless
    // the sender chose one; an entry naming none needs the sender's choice.
    const priced = await this.price(
      request.productId,
      region,
      request.variantId ?? wishedVariantId ?? null,
    );
    await this.assertPayable(priced.quote.businessId);

    const customerId = await this.billing.ensureCustomer(principal.id, region);
    let paymentMethodId: string | undefined;
    if (request.paymentMethodId != null) {
      const provider = await this.billing.providerIdFor(principal.id, request.paymentMethodId);
      if (provider === null) {
        throw new GiftRejectedError('unknown_method', 'That payment method is not yours.');
      }
      paymentMethodId = provider;
    }

    // 5.
    const limits = await this.config.get('gift.limits', region === undefined ? {} : { region });
    const gift = await this.store.transaction(async (manager) => {
      await this.store.lockSender(manager, principal.id);
      const dayStart = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
      // One after the other: they share the transaction's single connection.
      const today = await this.store.countSentSince(manager, principal.id, dayStart);
      const open = await this.store.countOpen(manager, principal.id);
      if (today >= limits.perSenderPerDay || open >= limits.openPerSender) {
        throw new GiftRejectedError(
          'limit_reached',
          today >= limits.perSenderPerDay
            ? `You can send ${limits.perSenderPerDay} gifts a day.`
            : `You can have ${limits.openPerSender} unredeemed gifts at once.`,
        );
      }
      return this.store.insert(manager, {
        productId: priced.quote.productId,
        businessId: priced.quote.businessId,
        productName: priced.quote.productName,
        businessName: priced.quote.businessName,
        ...(priced.quote.variantId == null
          ? {}
          : { variantId: priced.quote.variantId, variantLabel: priced.quote.variantLabel ?? '' }),
        senderId: principal.id,
        ...recipient,
        currency: priced.quote.currency,
        region: region ?? null,
        price: priced.quote.price,
        giftFee: priced.quote.giftFee,
        commission: priced.commission,
        commissionFeeScheduleId: priced.commissionFeeScheduleId,
      });
    });

    // 6.
    const transaction = await this.recordCharge(gift.id, priced, recipient.recipientKind, args);
    await this.store.attachTransaction(gift.id, transaction.id);

    let intent;
    try {
      intent = await this.stripe.createPaymentIntent({
        customerId,
        amount: priced.quote.total,
        currency: priced.quote.currency,
        ...(paymentMethodId === undefined ? {} : { paymentMethodId }),
        idempotencyKey: args.idempotencyKey ?? `gift:${transaction.id}`,
        metadata: {
          jeiger_user_id: principal.id,
          jeiger_transaction_id: transaction.id,
          jeiger_gift_id: gift.id,
        },
      });
    } catch (error) {
      // No intent exists, so no webhook will ever settle this row or this gift.
      await this.ledger.advance(transaction.id, 'failed');
      await this.gifts.paymentFailed(transaction.id, now);
      throw error;
    }
    await this.ledger.attachProviderRef(transaction.id, intent.id);

    // 7.
    let status: GiftPurchaseResult['status'] = 'pending';
    if (intent.status === 'succeeded') {
      await this.ledger.advance(transaction.id, 'succeeded');
      await this.gifts.activate(transaction.id, now);
      status = 'succeeded';
    } else if (intent.status === 'requires_action') {
      await this.ledger.advance(transaction.id, 'requires_action');
      status = 'requires_action';
    } else if (intent.status === 'canceled') {
      await this.ledger.advance(transaction.id, 'cancelled');
      await this.gifts.paymentFailed(transaction.id, now);
      status = 'cancelled';
    }

    return {
      giftId: gift.id,
      transactionId: transaction.id,
      status,
      clientSecret: intent.clientSecret,
      quote: priced.quote,
    };
  }

  /*
   * ----------------------------------------------------------------- internals
   */

  /**
   * The `gift` ledger row, `pending`, before Stripe is asked. A refusal here
   * (the ledger does not fail open — see `LEDGER`) abandons the gift, which
   * would otherwise wait for a webhook that can never come.
   */
  private async recordCharge(
    giftId: string,
    priced: PricedQuote,
    recipientKind: GiftRecipientKind,
    args: {
      readonly principal: Principal;
      readonly region?: string | undefined;
      readonly surface?: CommerceSurface | undefined;
    },
  ) {
    try {
      return await this.ledger.record({
        type: 'gift',
        payerId: args.principal.id,
        payeeId: priced.quote.businessId,
        giftId,
        amount: priced.quote.total,
        feeAmount: priced.quote.giftFee,
        taxAmount: 0,
        currency: priced.quote.currency,
        stream: 'gift_fee',
        surface: args.surface ?? 'home_masonry',
        ...(args.region === undefined ? {} : { region: args.region }),
        provider: 'stripe',
        status: 'pending',
        ...(priced.giftFeeScheduleId === null ? {} : { feeScheduleId: priced.giftFeeScheduleId }),
        metadata: {
          product_id: priced.quote.productId,
          ...(priced.quote.variantId == null ? {} : { variant_id: priced.quote.variantId }),
          recipient_kind: recipientKind,
          price: String(priced.quote.price),
        },
      });
    } catch (error) {
      await this.gifts.abandon(giftId);
      throw error;
    }
  }

  private async price(
    productId: string,
    region: string | undefined,
    variantId?: string | null,
  ): Promise<PricedQuote> {
    const product = await this.products.getPublic(productId).catch(() => null);
    if (product === null) throw new GiftRejectedError('not_found', 'No such product.');

    // TASK-294: a product sold in variants is gifted as one, at that one's price.
    const variant = await this.products.saleVariant(product.id, variantId);
    if (variant.kind === 'required') {
      throw new GiftRejectedError(
        'variant_required',
        'Choose which one to gift (a colour, a size…) first.',
      );
    }
    if (variant.kind === 'unavailable') {
      throw new GiftRejectedError('variant_unavailable', 'That option is not available.');
    }
    const priceMinor =
      variant.kind === 'variant'
        ? variant.priceMinor
        : product.priceMinor === null
          ? null
          : Number(product.priceMinor);
    if (priceMinor === null) {
      throw new GiftRejectedError(
        'not_priced',
        'That product has no price, so it cannot be gifted.',
      );
    }
    // Bookable now or ahead, in either vocabulary: a fully booked court or a
    // closed room is refused like an out-of-stock product (TASK-275). A
    // variant's own stock was checked by `saleVariant`.
    if (variant.kind !== 'variant' && !stockGiftable(product.stockStatus)) {
      throw new GiftRejectedError('out_of_stock', 'That product is not available.');
    }
    const business = await this.businesses.get(product.businessId);
    const price = priceMinor;
    const currency = product.currency as CurrencyCode;
    const scope = region === undefined ? {} : { region };

    let giftFee;
    let commission;
    try {
      [giftFee, commission] = await Promise.all([
        this.fees.resolveFee({ stream: 'gift_fee', ...scope }, price, currency),
        this.fees.resolveFee({ stream: 'commission_gift', ...scope }, price, currency),
      ]);
    } catch (error) {
      if (error instanceof FeeCurrencyMismatchError) {
        throw new GiftRejectedError(
          'fee_currency_mismatch',
          'Gifting is not priced in this product’s currency here yet.',
        );
      }
      throw error;
    }

    const expiresInDays = await this.config.get('gift.expiry_days', scope);
    return {
      quote: {
        productId: product.id,
        productName: product.name,
        ...(variant.kind === 'variant'
          ? { variantId: variant.id, variantLabel: variant.label }
          : {}),
        businessId: business.id,
        businessName: business.name,
        currency,
        price,
        giftFee: giftFee.feeAmount,
        total: giftChargeFor({ price, giftFee: giftFee.feeAmount }),
        expiresInDays,
      },
      commission: Math.min(commission.feeAmount, price),
      commissionFeeScheduleId: commission.row?.id ?? null,
      giftFeeScheduleId: giftFee.row?.id ?? null,
    };
  }

  private async assertPayable(businessId: string): Promise<void> {
    const account = await this.connect.accountFor('business', businessId);
    if (account === null || !account.payoutsEnabled) {
      throw new GiftRejectedError(
        'business_not_payable',
        'This business is not set up to receive gifts yet.',
      );
    }
  }

  private async recipient(
    principal: Principal,
    request: GiftCreateRequest,
  ): Promise<ResolvedRecipient & { readonly wishedVariantId?: string | null }> {
    const none = {
      recipientUserId: null,
      recipientEmail: null,
      recipientPhone: null,
      collectionId: null,
      collectionItemId: null,
    };
    const input = request.recipient;
    switch (input.kind) {
      case 'user':
        await this.assertAccount(principal.id, input.userId);
        return { ...none, recipientKind: 'user', recipientUserId: input.userId };
      case 'wishlist': {
        const target = await this.wishlists.giftTarget(principal, input.collectionId, input.itemId);
        if (target === null || target.productId !== request.productId) {
          throw new GiftRejectedError(
            'not_found',
            'That item is not on a wishlist you can gift from.',
          );
        }
        await this.assertAccount(principal.id, target.ownerId);
        return {
          ...none,
          recipientKind: 'wishlist',
          recipientUserId: target.ownerId,
          collectionId: input.collectionId,
          collectionItemId: input.itemId,
          wishedVariantId: target.variantId ?? null,
        };
      }
      case 'email':
        return {
          ...none,
          recipientKind: 'email' satisfies GiftRecipientKind,
          recipientEmail: this.vault.seal('gifts.recipient_email', input.email),
        };
      case 'phone':
        return {
          ...none,
          recipientKind: 'phone' satisfies GiftRecipientKind,
          recipientPhone: this.vault.seal('gifts.recipient_phone', input.phone),
        };
    }
  }

  /**
   * An account recipient exists (it has a profile name), is not the sender,
   * and is not blocked either way — a block hides both directions everywhere
   * (feature map §19), a gift included. Blocked and missing answer alike.
   */
  private async assertAccount(senderId: string, recipientId: string): Promise<void> {
    if (recipientId === senderId) {
      throw new GiftRejectedError('self_gift', 'You cannot send a gift to yourself.');
    }
    const [names, blocked] = await Promise.all([
      this.names.displayNamesOf([recipientId]),
      this.graph.isBlockedEitherWay(senderId, recipientId),
    ]);
    if (!names.has(recipientId) || blocked) {
      throw new GiftRejectedError('recipient_not_found', 'That person cannot be sent a gift.');
    }
  }
}
