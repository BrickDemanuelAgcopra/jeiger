/**
 * What partner billing tells a business's billing member (TASK-106b · `MON-3`):
 * `business.partner_payment_failed`.
 *
 * Best-effort, and it never fails the thing it reports — the statement is
 * already `failed` and the certification `past_due` when this runs. The
 * recipient is a `{ userId }`, so until PRD §12 q247 lets the engine resolve an
 * account's address it reaches push and inbox (P60). A statement with no
 * billing member tells nobody, and the log says so.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import { NotificationsService } from '../../../notification/notifications.service.js';
import { formatMinor } from '../../public-api/billing/api-billing.announcer.js';
import { PartnersStore } from '../partners.store.js';
import type { StatementRow } from './partner-billing.store.js';

@Injectable()
export class PartnerBillingAnnouncer {
  private readonly logger = new Logger(PartnerBillingAnnouncer.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly partners: PartnersStore,
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
  ) {}

  async paymentFailed(statement: StatementRow): Promise<void> {
    const recipient = statement.billingUserId;
    if (recipient === null) {
      this.logger.warn(
        `partner statement ${statement.id} failed and its business has no billing member`,
      );
      return;
    }
    try {
      const [facts, program] = await Promise.all([
        this.providers.describe([statement.businessId]).catch(() => undefined),
        this.partners.program(statement.programId).catch(() => null),
      ]);
      await this.notifications.trigger({
        templateKey: 'business.partner_payment_failed',
        recipients: [{ userId: recipient }],
        variables: {
          businessName: facts?.get(statement.businessId)?.name ?? 'Your business',
          programName: program?.name ?? 'the certified partner program',
          month: statement.month,
          amount: formatMinor(statement.amountMinor, statement.currency),
        },
        idempotencyKey: `partner-payment-failed:${statement.id}:${String(statement.attempts)}`,
      });
    } catch (error) {
      this.logger.error(
        `could not announce business.partner_payment_failed for ${statement.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
