/**
 * `payment_intent.*` — the outcome of a charge that is **not** a subscription
 * invoice.
 *
 * Subscription money arrives through `invoice.*`, which knows the plan and the
 * period; this handler exists for everything else that will move money through
 * Stripe — gifts (P76), settlements and the RPS-loser charge (P77), tickets
 * (P86), advertising invoices and promotions (P79), boosts (P87), coin packs (P102b). Each of those records its
 * `transactions` row as `pending` when it creates the PaymentIntent, and this
 * is what moves it to `succeeded` or `failed` when Stripe decides.
 *
 * ## It advances a row; it never creates one
 *
 * A PaymentIntent JEIGER has no ledger row for is logged and ignored. Creating
 * one here would mean inventing a `type`, a `stream` and a `surface` from a
 * payload that carries none of them — and a `transactions` row with a guessed
 * stream is worse than no row, because it lands in a revenue report as
 * something it is not. The reconciliation report counts these instead.
 *
 * P68's consumable packs are the first PaymentIntents JEIGER raises itself and
 * P76's gifts the second;
 * before them the only producer was Stripe's own subscription billing, whose
 * intents belong to invoices — which is why an intent with no row is logged at
 * `debug` rather than `warn`.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Transaction } from '@jeiger/contracts';

import { AD_PAYMENT_TYPES, AdPaymentAnnouncer } from '../../ad-billing/ad-payment.announcer.js';
import {
  API_INVOICE_INTENT_KEY,
  API_INVOICE_TRANSACTION_TYPE,
} from '../../api-billing/api-billing.service.js';
import { ApiPaymentAnnouncer } from '../../api-billing/api-payment.announcer.js';
import {
  PARTNER_STATEMENT_INTENT_KEY,
  PARTNER_STATEMENT_TRANSACTION_TYPE,
} from '../../partner-billing/partner-billing.service.js';
import { PartnerPaymentAnnouncer } from '../../partner-billing/partner-payment.announcer.js';
import {
  DATA_LICENCE_INVOICE_INTENT_KEY,
  DATA_LICENCE_TRANSACTION_TYPE,
} from '../../data-licence-billing/data-licence-billing.service.js';
import { DataLicencePaymentAnnouncer } from '../../data-licence-billing/data-licence-payment.announcer.js';
import {
  SDK_INVOICE_INTENT_KEY,
  SDK_LICENCE_TRANSACTION_TYPE,
} from '../../sdk-billing/sdk-billing.service.js';
import { SdkPaymentAnnouncer } from '../../sdk-billing/sdk-payment.announcer.js';
import {
  TICKET_TRANSACTION_TYPE,
  TicketPaymentAnnouncer,
} from '../../tickets/ticket-payment.announcer.js';
import { CoinPurchaseService } from '../../coins/coin-purchase.service.js';
import { DONATION_TRANSACTION_TYPE } from '../../donations/donation-billing.service.js';
import { DonationPaymentAnnouncer } from '../../donations/donation-payment.announcer.js';
import { VENUE_BOOKING_TRANSACTION_TYPE } from '../../venue-billing/venue-booking-billing.service.js';
import { VenueBookingPaymentAnnouncer } from '../../venue-billing/venue-booking-payment.announcer.js';
import {
  TOURNAMENT_ENTRY_TRANSACTION_TYPE,
  TOURNAMENT_FEE_BILL_TRANSACTION_TYPE,
} from '../../tournament-billing/tournament-entry-billing.service.js';
import { TournamentEntryPaymentAnnouncer } from '../../tournament-billing/tournament-entry-payment.announcer.js';
import { DUES_TRANSACTION_TYPE } from '../../dues/dues-billing.service.js';
import { DuesPaymentAnnouncer } from '../../dues/dues-payment.announcer.js';
import { LedgerService } from '../../ledger/ledger.service.js';
import { GiftService } from '../../gifts/gift.service.js';
import { SettlementService } from '../../settlements/settlement.service.js';
import { LifetimePurchaseService } from '../../subscriptions/lifetime-purchase.service.js';
import { ConsumablePurchaseService } from '../../wallet/consumable-purchase.service.js';
import { idOf, nested, objectOf, str } from '../stripe-events.js';

@Injectable()
export class PaymentIntentWebhookHandler {
  private readonly logger = new Logger(PaymentIntentWebhookHandler.name);

  constructor(
    private readonly ledger: LedgerService,
    private readonly purchases: ConsumablePurchaseService,
    private readonly gifts: GiftService,
    private readonly settlements: SettlementService,
    private readonly adPayments: AdPaymentAnnouncer,
    private readonly ticketPayments: TicketPaymentAnnouncer,
    private readonly apiPayments: ApiPaymentAnnouncer,
    private readonly lifetime: LifetimePurchaseService,
    private readonly coins: CoinPurchaseService,
    private readonly duesPayments: DuesPaymentAnnouncer,
    private readonly donationPayments: DonationPaymentAnnouncer,
    private readonly partnerPayments: PartnerPaymentAnnouncer,
    private readonly dataLicencePayments: DataLicencePaymentAnnouncer,
    private readonly sdkPayments: SdkPaymentAnnouncer,
    /** TASK-241d: an organizer's court prepayment, `modules/restaurant`'s to settle. */
    private readonly venueBookingPayments: VenueBookingPaymentAnnouncer,
    /**
     * TASK-244c: a player's share of a paid tournament entry, `modules/tournament`'s
     * to settle. Optional and last, so the suites' positional constructions need
     * no new stub; Nest always supplies it.
     */
    @Optional() private readonly tournamentEntryPayments?: TournamentEntryPaymentAnnouncer,
  ) {}

  async handle(type: string, payload: Record<string, unknown>): Promise<void> {
    const intent = objectOf(payload);
    const intentId = str(intent, 'id');
    if (intentId === null) return;

    // An intent raised for an invoice is the invoice handler's; advancing it
    // here as well would be two writers on one row.
    if (idOf(intent, 'invoice') !== null) return;

    const existing =
      (await this.ledger.findByProviderRef('stripe', intentId)) ??
      (await this.claimByMetadata(intent, intentId));
    if (existing === null) {
      this.logger.debug(`${type} for ${intentId}, which has no ledger row here`);
      return;
    }

    // P77: a settlement share decides its own ledger moves — a pay-link intent
    // stays open through a failed card, which the generic path below would end.
    if (existing.type === 'settlement') {
      await this.settlement(type, existing, intent);
      return;
    }

    if (type === 'payment_intent.succeeded') {
      await this.ledger.advance(existing.id, 'succeeded');
      // P68: a consumable pack is credited when, and only when, the money has
      // arrived. `fulfil` is idempotent on the transaction, so a redelivery —
      // or an intent the checkout already fulfilled synchronously — credits
      // once.
      if (existing.type === 'consumable') await this.purchases.fulfil(existing.id);
      // P102b: a coin pack, the same way — credited through `COIN_WALLET` once,
      // keyed on the charge.
      if (existing.type === 'virtual_goods') await this.coins.fulfil(existing.id);
      // P76: a gift is activated — its code minted and the recipient told —
      // when, and only when, the money has arrived. Idempotent on the gift's
      // status, so a redelivery or a synchronous success activates once.
      if (existing.type === 'gift') await this.gifts.activate(existing.id);
      // TASK-092b: a lifetime plan is granted when, and only when, the money has
      // arrived. `fulfil` reads the row's own terms and ignores every
      // `subscription` row that is not a lifetime sale; it is keyed on the
      // charge, so a redelivery or a synchronous success grants once.
      if (existing.type === 'subscription') await this.lifetime.fulfil(existing.id);
      // P79: an invoice of auction spend or a promotion is the ads module's to
      // settle; it hears through `ad.payment.updated` and is idempotent on it.
      await this.adPayments.announce(existing, 'succeeded', adReferenceOf(intent));
      // P86b: a ticket order is `modules/rsvp`'s, so commerce announces rather
      // than calls. `ticket-order-settle` re-reads this row if the envelope is
      // lost.
      await this.ticketPayments.announce(existing, 'succeeded');
      // P103a: so is a membership dues charge; the dues sweep re-reads the row.
      await this.duesPayments.announce(existing, 'succeeded');
      // P103b: and a donation; the fundraising sweep re-reads the row.
      await this.donationPayments.announce(existing, 'succeeded');
      await this.venueBookingPayments.announce(existing, 'succeeded');
      await this.tournamentEntryPayments?.announce(existing, 'succeeded');
      // P91b: an API invoice is the public API module's; `api.payment.updated`.
      await this.apiPayments.announce(existing, 'succeeded', apiInvoiceOf(intent));
      // P106b: and a partner statement is the partners module's; `partner.payment.updated`.
      await this.partnerPayments.announce(existing, 'succeeded', partnerStatementOf(intent));
      // TASK-106j: and a data licence invoice is data licensing's; `data_licence.payment.updated`.
      await this.dataLicencePayments.announce(existing, 'succeeded', dataLicenceInvoiceOf(intent));
      // TASK-107d: and an SDK bill is SDK licensing's; `sdk.payment.updated`.
      await this.sdkPayments.announce(existing, 'succeeded', sdkInvoiceOf(intent));
      return;
    }
    if (type === 'payment_intent.payment_failed') {
      // P79 · the P77 pay-link rule: an advertising payment a person confirms
      // in the browser survives a declined card — they may try another on the
      // same intent — so its row stays open for the success that can follow.
      // (An off-session invoice charge's decline is recorded where it is made.)
      if (AD_PAYMENT_TYPES.includes(existing.type)) {
        await this.adPayments.announce(existing, 'failed', adReferenceOf(intent));
        return;
      }
      // TASK-092b: so does a lifetime purchase confirmed in the browser —
      // advancing it to `failed` would refuse the success a second card brings.
      if (await this.lifetime.isLifetimeSale(existing)) {
        this.logger.log(`lifetime payment ${intentId} declined; the intent stays open`);
        return;
      }
      // P91b: an API invoice paid by hand survives a declined card the same way.
      if (existing.type === API_INVOICE_TRANSACTION_TYPE) {
        await this.apiPayments.announce(existing, 'failed', apiInvoiceOf(intent));
        return;
      }
      // P106b: so does a partner statement paid by hand.
      if (existing.type === PARTNER_STATEMENT_TRANSACTION_TYPE) {
        await this.partnerPayments.announce(existing, 'failed', partnerStatementOf(intent));
        return;
      }
      // TASK-106j: so does a data licence invoice paid by hand.
      if (existing.type === DATA_LICENCE_TRANSACTION_TYPE) {
        await this.dataLicencePayments.announce(existing, 'failed', dataLicenceInvoiceOf(intent));
        return;
      }
      // TASK-107d: so does an SDK bill paid by hand.
      if (existing.type === SDK_LICENCE_TRANSACTION_TYPE) {
        await this.sdkPayments.announce(existing, 'failed', sdkInvoiceOf(intent));
        return;
      }
      // PRD §12 q489: so does a gift. The sender confirms it in the browser and
      // may try another card on the same intent; cancelling the gift here took
      // the money that second card paid and left the gift cancelled. A gift's
      // row and the gift close on `payment_intent.canceled`, or where the
      // checkout itself fails before the sender holds an intent.
      if (existing.type === 'gift') {
        this.logger.log(`gift payment ${intentId} declined; the intent stays open`);
        return;
      }
      await this.ledger.advance(existing.id, 'failed');
      await this.ticketPayments.announce(existing, 'failed');
      await this.duesPayments.announce(existing, 'failed');
      await this.donationPayments.announce(existing, 'failed');
      await this.venueBookingPayments.announce(existing, 'failed');
      await this.tournamentEntryPayments?.announce(existing, 'failed');
      this.logger.warn(
        `payment ${intentId} failed: ${str(nested(intent, 'last_payment_error'), 'code') ?? 'no code'}`,
      );
      return;
    }
    if (type === 'payment_intent.canceled') {
      await this.ledger.advance(existing.id, 'cancelled');
      if (existing.type === 'gift') await this.gifts.paymentFailed(existing.id);
      await this.adPayments.announce(existing, 'cancelled', adReferenceOf(intent));
      await this.ticketPayments.announce(existing, 'cancelled');
      await this.duesPayments.announce(existing, 'cancelled');
      await this.donationPayments.announce(existing, 'cancelled');
      await this.venueBookingPayments.announce(existing, 'cancelled');
      await this.tournamentEntryPayments?.announce(existing, 'cancelled');
      await this.apiPayments.announce(existing, 'cancelled', apiInvoiceOf(intent));
      await this.partnerPayments.announce(existing, 'cancelled', partnerStatementOf(intent));
      await this.dataLicencePayments.announce(existing, 'cancelled', dataLicenceInvoiceOf(intent));
      await this.sdkPayments.announce(existing, 'cancelled', sdkInvoiceOf(intent));
      return;
    }
    if (type === 'payment_intent.requires_action') {
      await this.ledger.advance(existing.id, 'requires_action');
    }
  }

  private async settlement(
    type: string,
    existing: Transaction,
    intent: Record<string, unknown>,
  ): Promise<void> {
    if (type === 'payment_intent.succeeded') {
      await this.ledger.advance(existing.id, 'succeeded');
      await this.settlements.paymentSucceeded(existing.id);
    } else if (type === 'payment_intent.payment_failed') {
      const code = str(nested(intent, 'last_payment_error'), 'code') ?? 'payment_failed';
      await this.settlements.paymentFailed(existing, code);
    } else if (type === 'payment_intent.canceled') {
      await this.settlements.paymentCanceled(existing);
    } else if (type === 'payment_intent.requires_action') {
      await this.ledger.advance(existing.id, 'requires_action');
    }
  }

  /**
   * The race P68 opens: the checkout records the row, creates the intent and
   * *then* cites the intent on the row, and a fast `payment_intent.succeeded`
   * can arrive in between. The intent carries the row's id in metadata JEIGER
   * set itself (the payload is signature-verified), so an uncited `pending`
   * consumable row with that id is claimed here rather than the delivery being
   * dropped — which would leave a paid pack uncredited for good.
   */
  private async claimByMetadata(
    intent: Record<string, unknown>,
    intentId: string,
  ): Promise<Transaction | null> {
    const transactionId = str(nested(intent, 'metadata'), 'jeiger_transaction_id');
    if (transactionId === null) return null;
    const row = await this.ledger.findById(transactionId).catch(() => null);
    // P76: a gift's charge is raised the same way and races the same way.
    // P77: a settlement share's intent is raised the same way.
    // P79: so are an advertising invoice's and a promotion's.
    // P86b: so is a ticket order's. P91b: and an API invoice's. TASK-092b: and
    // a lifetime plan's — the only `subscription` rows raised this way; a
    // renewal's row is written by the invoice handler already citing its intent.
    if (
      row === null ||
      ![
        'consumable',
        'subscription',
        'gift',
        'settlement',
        'ad_spend',
        'boost',
        TICKET_TRANSACTION_TYPE,
        API_INVOICE_TRANSACTION_TYPE,
        // P102b: and a coin pack's.
        'virtual_goods',
        // P103a: and a membership dues charge's.
        DUES_TRANSACTION_TYPE,
        // P103b: and a donation's.
        DONATION_TRANSACTION_TYPE,
        // TASK-241d: and a court prepayment's.
        VENUE_BOOKING_TRANSACTION_TYPE,
        // TASK-244c: and a tournament entry share's.
        TOURNAMENT_ENTRY_TRANSACTION_TYPE,
        // TASK-244h: and an organizer's offline-fee bill's.
        TOURNAMENT_FEE_BILL_TRANSACTION_TYPE,
        // P106b: and a partner statement's.
        PARTNER_STATEMENT_TRANSACTION_TYPE,
        // TASK-106j: and a data licence invoice's.
        DATA_LICENCE_TRANSACTION_TYPE,
        // TASK-107d: and an SDK bill's.
        SDK_LICENCE_TRANSACTION_TYPE,
      ].includes(row.type)
    ) {
      return null;
    }
    if (row.providerRef !== null) return null;
    return this.ledger.attachProviderRef(row.id, intentId);
  }
}

/** The invoice or campaign an advertising payment is for, as P79 set it on the intent. */
function adReferenceOf(intent: Record<string, unknown>): string | null {
  return str(nested(intent, 'metadata'), 'jeiger_ad_reference');
}

/** The API invoice a payment is for, as P91b set it on the intent. */
function apiInvoiceOf(intent: Record<string, unknown>): string | null {
  return str(nested(intent, 'metadata'), API_INVOICE_INTENT_KEY);
}

/** The partner statement a payment is for, as P106b set it on the intent. */
function partnerStatementOf(intent: Record<string, unknown>): string | null {
  return str(nested(intent, 'metadata'), PARTNER_STATEMENT_INTENT_KEY);
}

/** The data licence invoice a payment is for, as TASK-106j set it on the intent. */
function dataLicenceInvoiceOf(intent: Record<string, unknown>): string | null {
  return str(nested(intent, 'metadata'), DATA_LICENCE_INVOICE_INTENT_KEY);
}

/** The SDK invoice or rev-share statement a payment is for, as TASK-107d set it on the intent. */
function sdkInvoiceOf(intent: Record<string, unknown>): string | null {
  return str(nested(intent, 'metadata'), SDK_INVOICE_INTENT_KEY);
}
