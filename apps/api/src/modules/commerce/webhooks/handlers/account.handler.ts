/**
 * `account.updated` and `payout.*` — the Connect side (`PAY-1`).
 *
 * `account.updated` is the only way JEIGER learns that an Express onboarding
 * finished, or that Stripe has asked a connected account for more information.
 * It is applied from the payload rather than by re-fetching, because a batch of
 * a hundred accounts updated at once would otherwise be a hundred API calls for
 * data Stripe has just sent.
 *
 * `payout.*` is beyond the P26 prompt's list and is here because feature map
 * §28's finance console asks for "payouts" and nothing else can answer it. The
 * three events describe one payout and arrive separately and out of order, so
 * the store upserts.
 *
 * **Neither touches the ledger.** A Connect payout moves money out of JEIGER's
 * Stripe balance to a connected account, and the `transactions` row for that is
 * written by the module that *initiated* it — settlements (P77), gift
 * fulfilment (P76), organizer ticket revenue (P86). Writing one here as well
 * would double-count every payout. The `payouts` table is a projection for the
 * console, which is why it has no `transaction_id`.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { CurrencyCode, PayoutStatus } from '@jeiger/contracts';

import { ConnectService } from '../../connect/connect.service.js';
import { currencyOf, num, objectOf, seconds, str, strings, nested } from '../stripe-events.js';

@Injectable()
export class AccountWebhookHandler {
  private readonly logger = new Logger(AccountWebhookHandler.name);

  constructor(private readonly connect: ConnectService) {}

  async handleAccountUpdated(payload: Record<string, unknown>): Promise<void> {
    const account = objectOf(payload);
    const stripeAccountId = str(account, 'id');
    if (stripeAccountId === null) return;

    const requirements = nested(account, 'requirements');
    const defaultCurrency = str(account, 'default_currency');

    await this.connect.applyAccountUpdate({
      stripeAccountId,
      chargesEnabled: account['charges_enabled'] === true,
      payoutsEnabled: account['payouts_enabled'] === true,
      detailsSubmitted: account['details_submitted'] === true,
      currentlyDue: strings(requirements, 'currently_due'),
      defaultCurrency:
        defaultCurrency === null ? null : (defaultCurrency.toUpperCase() as CurrencyCode),
    });
  }

  async handlePayout(type: string, payload: Record<string, unknown>): Promise<void> {
    const payout = objectOf(payload);
    const stripePayoutId = str(payout, 'id');
    if (stripePayoutId === null) return;

    /*
     * A Connect event carries the connected account in the *envelope*'s
     * `account` field, not in `data.object` — the payout object itself is the
     * connected account's own view and has no reference back to it. Without
     * this the payout could not be attributed to a payout account at all.
     */
    const stripeAccountId = str(payload, 'account');
    if (stripeAccountId === null) {
      this.logger.warn(`${type} ${stripePayoutId} carries no connected account id`);
      return;
    }

    await this.connect.recordPayout({
      stripeAccountId,
      stripePayoutId,
      amount: num(payout, 'amount') ?? 0,
      currency: currencyOf(payout) as CurrencyCode,
      status: payoutStatusOf(str(payout, 'status')),
      arrivalDate: seconds(payout, 'arrival_date'),
      failureCode: str(payout, 'failure_code'),
    });
  }
}

/**
 * Stripe's payout status, narrowed to the catalogue.
 *
 * An unknown value resolves to `pending` rather than being written through: the
 * column is CHECK-constrained, so an unmapped status from a future API version
 * would fail the insert and make Stripe retry a payout notification for three
 * days. `pending` is the honest reading of "something we do not recognise has
 * happened to this payout", and the console shows the raw event beside it.
 */
function payoutStatusOf(status: string | null): PayoutStatus {
  switch (status) {
    case 'paid':
    case 'in_transit':
    case 'failed':
    case 'canceled':
    case 'pending':
      return status;
    default:
      return 'pending';
  }
}
