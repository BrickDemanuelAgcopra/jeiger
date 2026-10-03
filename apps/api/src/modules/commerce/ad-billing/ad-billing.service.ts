/**
 * `AD_BILLING`'s implementation (P79 · `ADS-1`, `ADS-2`; ADR-087 §4). See the
 * port for the contract. The charging itself is `PlatformChargeService`'s,
 * shared with the public API's invoices since P91b so the two sellers cannot
 * drift on the ledger and off-session rules; this file names what an
 * advertising payment is recorded as.
 *
 * Two ledger choices worth stating:
 *
 * - **`fee_amount` is the whole amount.** Advertising is JEIGER's own revenue
 *   with no payee, so all of it is the platform's take — the finance console's
 *   net-revenue column must say so rather than show a zero "fee" on money
 *   JEIGER kept.
 * - **An invoice is one row on stream `ad_cpc`** — `MON-2`'s "ad auction/CPC"
 *   stream — even when some of its spend was CPM, with the split in the
 *   metadata. One PaymentIntent is one row; splitting it would be two rows
 *   citing one charge (PRD §12 q512).
 */

import { Inject, Injectable } from '@nestjs/common';

import { BillingService } from '../billing/billing.service.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { RefundService } from '../refunds/refund.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import {
  AdBillingRejectedError,
  type AdBillingPort,
  type AdChargeOutcome,
  type AdChargeRequest,
  type AdCheckoutRequest,
  type AdCheckoutResult,
  type AdPaymentType,
} from './ad-billing.port.js';
import {
  PlatformChargeRejectedError,
  PlatformChargeService,
  type PlatformChargeKind,
} from './platform-charge.service.js';

/** The ledger stream each advertising payment is recorded on. */
export const AD_PAYMENT_STREAMS: Readonly<Record<AdPaymentType, 'ad_cpc' | 'boost'>> = {
  ad_spend: 'ad_cpc',
  boost: 'boost',
};

function kindOf(type: AdPaymentType): PlatformChargeKind {
  return {
    type,
    stream: AD_PAYMENT_STREAMS[type],
    ledgerReferenceKey: 'ad_reference',
    intentReferenceKey: 'jeiger_ad_reference',
    label: type === 'ad_spend' ? 'ad invoice' : 'ad promotion',
  };
}

@Injectable()
export class AdBillingService implements AdBillingPort {
  private readonly charges: PlatformChargeService;

  constructor(
    billing: BillingService,
    ledger: LedgerService,
    private readonly refunds: RefundService,
    @Inject(STRIPE_GATEWAY) stripe: StripeGatewayPort,
  ) {
    this.charges = new PlatformChargeService(billing, ledger, stripe);
  }

  hasSavedMethod(userId: string): Promise<boolean> {
    return this.charges.hasSavedMethod(userId);
  }

  chargeSaved(request: AdChargeRequest): Promise<AdChargeOutcome> {
    return this.charges.chargeSaved(kindOf('ad_spend'), request);
  }

  async checkout(request: AdCheckoutRequest): Promise<AdCheckoutResult> {
    try {
      return await this.charges.checkout(kindOf(request.type), request);
    } catch (error) {
      if (error instanceof PlatformChargeRejectedError) {
        // `no_method` answers only `useDefaultMethod`, which this seller never asks.
        throw new AdBillingRejectedError(
          error.reason === 'no_method' ? 'unknown_method' : error.reason,
          error.message,
        );
      }
      throw error;
    }
  }

  async refund(transactionId: string, actorId: string | null): Promise<void> {
    await this.refunds.refund({
      transactionId,
      actorId,
      reason: 'requested_by_customer',
      surface: actorId === null ? 'system' : 'admin',
      enforceWindow: false,
      idempotencyKey: `ad-refund:${transactionId}`,
    });
  }
}
