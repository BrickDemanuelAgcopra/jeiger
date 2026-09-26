/**
 * What the public API tells a business's billing member (P91b · `MON-3`):
 * `business.api_payment_failed` and `business.api_usage_alert`.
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
import { NotificationsService } from '../../../notification/notifications.service.js';
import type { ApiInvoiceRow } from '../public-api.types.js';

export interface UsageAlert {
  readonly recipientUserId: string | null;
  readonly businessId: string;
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
  ) {}

  async paymentFailed(invoice: ApiInvoiceRow, applicationName: string): Promise<void> {
    const recipient = invoice.billingUserId;
    if (recipient === null) {
      this.logger.warn(`API invoice ${invoice.id} failed and the business has no billing member`);
      return;
    }
    await this.safely(`business.api_payment_failed for ${invoice.id}`, async () => {
      await this.notifications.trigger({
        templateKey: 'business.api_payment_failed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName: await this.nameOf(invoice.businessId),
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
          businessName: await this.nameOf(alert.businessId),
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

  private async nameOf(businessId: string): Promise<string> {
    const facts = await this.providers.describe([businessId]).catch(() => undefined);
    return facts?.get(businessId)?.name ?? 'Your business';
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
