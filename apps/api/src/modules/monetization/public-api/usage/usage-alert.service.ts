/**
 * Usage alerts to the billing member (P91b · TASK-091b "usage alerts"; feature
 * map §39 "usage dashboards"; ADR-119 §6; PRD §12 q763).
 *
 * After the hourly rollup writes an **open** month, this asks
 * `apiUsageAlertsDue` — a pure function in `@jeiger/contracts` — which of
 * `public_api.usage_alert_percents` the month's calls have reached that were
 * not already sent, **records** them (`api_usage_alerts`, one row per
 * application, month and percentage, `ON CONFLICT DO NOTHING`) and tells the
 * billing member about the highest one it inserted. Recording first is what
 * makes it once: a rerun, or two rollups at once, find the row and send
 * nothing. Two thresholds crossed in one hour are one message (q342).
 *
 * Never fails the rollup: an alert is information, and a month whose figures
 * were written must not be retried because a notice could not be composed.
 */

import { Injectable, Logger } from '@nestjs/common';
import { apiUsageAlertsDue } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';
import { ApiBillingAnnouncer } from '../billing/api-billing.announcer.js';
import { ApiBillingStore } from '../billing/api-billing.store.js';
import { ownerOf } from '../public-api.owner.js';
import type { ApiApplicationRow } from '../public-api.types.js';

@Injectable()
export class UsageAlertService {
  private readonly logger = new Logger(UsageAlertService.name);

  constructor(
    private readonly store: ApiBillingStore,
    private readonly config: ConfigStore,
    private readonly announcer: ApiBillingAnnouncer,
  ) {}

  /** @returns the percentage announced, or `null`. */
  async check(
    application: ApiApplicationRow,
    month: string,
    calls: number,
    includedCalls: number,
  ): Promise<number | null> {
    try {
      const percents = await this.config.get('public_api.usage_alert_percents');
      if (percents.length === 0) return null;
      const sent = await this.store.alertsSent(application.id, month);
      const due = apiUsageAlertsDue(calls, includedCalls, percents, sent);
      if (due.notify === null) return null;
      const inserted = await this.store.recordAlerts(application.id, month, due.record);
      if (!inserted.includes(due.notify)) return null;
      const owner = ownerOf(application);
      const account = await this.store.findAccount(owner);
      await this.announcer.usageAlert({
        recipientUserId: account?.billingUserId ?? null,
        owner,
        applicationId: application.id,
        applicationName: application.name,
        month,
        percent: due.notify,
        calls,
        includedCalls,
      });
      return due.notify;
    } catch (error) {
      this.logger.error(
        `could not check usage alerts for ${application.id} in ${month}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }
}
