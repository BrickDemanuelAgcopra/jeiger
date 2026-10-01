/**
 * What the public API tells a business's billing member (P91b · `MON-3`):
 * `business.api_payment_failed` and `business.api_usage_alert` — and, since
 * P100h, a Pro Network's, through the same two templates with the network's
 * name in `businessName` (the variable is the owner's name; q922).
 *
 * Both are best-effort and never fail the thing they report — an invoice has
 * already been marked failed, an alert already recorded, when these run. The
 * recipient is a `{ userId }`, so until PRD §12 q247 lets the engine resolve an
 * account's address it reaches push and inbox (P60). A business with no billing
 * member tells nobody, and the log says so.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import {
  NETWORK_API_OWNERS,
  type NetworkApiOwnersPort,
} from '../../../group/networks/network-api-owners.port.js';
import { NotificationsService } from '../../../notification/notifications.service.js';
import { ownerOf } from '../public-api.owner.js';
import type { ApiInvoiceRow, ApiOwner } from '../public-api.types.js';

export interface UsageAlert {
  readonly recipientUserId: string | null;
  readonly owner: ApiOwner;
  readonly applicationId: string;
  readonly applicationName: string;
  readonly month: string;
  readonly percent: number;
  readonly calls: number;
  readonly includedCalls: number;
}

@Injectable()
export class ApiBillingAnnouncer {
  private readonly logger = new Logger(ApiBillingAnnouncer.name);

  constructor(
    private readonly notifications: NotificationsService,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    @Inject(NETWORK_API_OWNERS) private readonly networks: NetworkApiOwnersPort,
  ) {}

  async paymentFailed(invoice: ApiInvoiceRow, applicationName: string): Promise<void> {
    const recipient = invoice.billingUserId;
    if (recipient === null) {
      this.logger.warn(`API invoice ${invoice.id} failed and its owner has no billing member`);
      return;
    }
    await this.safely(`business.api_payment_failed for ${invoice.id}`, async () => {
      await this.notifications.trigger({
        templateKey: 'business.api_payment_failed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName: await this.nameOf(ownerOf(invoice)),
          applicationName,
          month: invoice.month,
          amount: formatMinor(invoice.amountMinor, invoice.currency),
        },
        idempotencyKey: `api-payment-failed:${invoice.id}:${String(invoice.attempts)}`,
      });
    });
  }

  async usageAlert(alert: UsageAlert): Promise<void> {
    const recipient = alert.recipientUserId;
    if (recipient === null) {
      this.logger.log(
        `API application ${alert.applicationId} reached ${String(alert.percent)}% and the business has no billing member to tell`,
      );
      return;
    }
    await this.safely(`business.api_usage_alert for ${alert.applicationId}`, async () => {
      await this.notifications.trigger({
        templateKey: 'business.api_usage_alert',
        recipients: [{ userId: recipient }],
        variables: {
          businessName: await this.nameOf(alert.owner),
          applicationName: alert.applicationName,
          month: alert.month,
          percent: String(alert.percent),
          calls: alert.calls.toLocaleString('en'),
          includedCalls: alert.includedCalls.toLocaleString('en'),
        },
        idempotencyKey: `api-usage-alert:${alert.applicationId}:${alert.month}:${String(alert.percent)}`,
      });
    });
  }

  private async nameOf(owner: ApiOwner): Promise<string> {
    if (owner.type === 'network') {
      const network = await this.networks.describe([owner.id]).catch(() => undefined);
      return network?.get(owner.id)?.name ?? 'Your network';
    }
    const facts = await this.providers.describe([owner.id]).catch(() => undefined);
    return facts?.get(owner.id)?.name ?? 'Your business';
  }

  private async safely(what: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.logger.error(
        `could not announce ${what}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}

/**
 * Minor units as display text — `1250 EUR` → `€12.50` — with integer arithmetic
 * handed to `Intl` as a string, so no amount passes through a float. A sibling of
 * the ads announcer's formatter (the P56 allowance for an eight-line formatter),
 * kept here so this module imports nothing of the ads module's.
 */
export function formatMinor(minor: number, currency: string): string {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  const whole = BigInt(Math.abs(Math.trunc(minor)));
  const scale = 10n ** BigInt(digits);
  const decimal =
    digits === 0
      ? `${whole}`
      : `${whole / scale}.${(whole % scale).toString().padStart(digits, '0')}`;
  return format.format(`${minor < 0 ? '-' : ''}${decimal}` as Intl.StringNumericLiteral);
}
