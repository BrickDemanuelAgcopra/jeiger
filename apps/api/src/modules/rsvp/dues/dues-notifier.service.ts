/**
 * Everything dues tell anybody (`RSVP-5`; feature map §14 row 7, §32 Events;
 * P103a).
 *
 * | Template | To | When |
 * |---|---|---|
 * | `events.dues_renewal_upcoming` | the member | each `dues.renewal_reminder_hours` before a renewal |
 * | `events.dues_paid` | the member | a period was paid |
 * | `events.dues_payment_failed` | the member | a renewal was declined and will be retried |
 * | `events.dues_lapsed` | the member | every retry failed |
 * | `events.dues_waived` | the member | an organizer waived a period |
 * | `events.dues_refunded` | the member | a payment went back |
 * | `events.dues_payout_sent` | the organizer | a period was transferred to them |
 *
 * `RsvpNotifier`'s rules: every trigger carries an idempotency key naming what
 * it is about and the instant that made it true, and **a failed trigger is
 * logged, never thrown** — the money has moved, and a notification engine that
 * is unwell must not turn a recorded payment into an error. The group's name
 * and slug are read through `GROUP_EVENTS` when the notice is sent.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { NotificationsService } from '../../notification/notifications.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import type { DuesChargeRow, MemberDuesRow } from './dues.entity.js';
import { minorUnits } from '../tickets/ticket.store.js';

@Injectable()
export class DuesNotifier {
  private readonly logger = new Logger(DuesNotifier.name);

  constructor(
    private readonly notifications: NotificationsService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
  ) {}

  async renewalUpcoming(dues: MemberDuesRow, amountMinor: number, dueAt: Date): Promise<void> {
    await this.send('events.dues_renewal_upcoming', dues.userId, dues.groupId, {
      variables: { amount: money(amountMinor, dues.currency), dueAt: dueAt.toISOString() },
      idempotencyKey: `dues-reminder:${dues.id}:${dueAt.getTime()}:${dues.nextReminderAt?.getTime() ?? 0}`,
    });
  }

  async paid(dues: MemberDuesRow, charge: DuesChargeRow): Promise<void> {
    await this.send('events.dues_paid', charge.payerUserId, dues.groupId, {
      variables: {
        amount: money(minorUnits(charge.totalMinor), charge.currency),
        paidThrough: charge.periodEnd.toISOString(),
      },
      idempotencyKey: `dues-paid:${charge.id}`,
    });
  }

  async paymentFailed(charge: DuesChargeRow, nextRetryAt: Date | null): Promise<void> {
    await this.send('events.dues_payment_failed', charge.payerUserId, charge.groupId, {
      variables: {
        amount: money(minorUnits(charge.totalMinor), charge.currency),
        nextRetryAt: nextRetryAt?.toISOString() ?? '',
      },
      idempotencyKey: `dues-failed:${charge.id}:${charge.attempts}`,
    });
  }

  async lapsed(charge: DuesChargeRow): Promise<void> {
    await this.send('events.dues_lapsed', charge.payerUserId, charge.groupId, {
      variables: { amount: money(minorUnits(charge.totalMinor), charge.currency) },
      idempotencyKey: `dues-lapsed:${charge.id}`,
    });
  }

  async waived(dues: MemberDuesRow, paidThrough: Date, key: string): Promise<void> {
    await this.send('events.dues_waived', dues.userId, dues.groupId, {
      variables: { paidThrough: paidThrough.toISOString() },
      idempotencyKey: `dues-waived:${key}`,
    });
  }

  async refunded(charge: DuesChargeRow, amountMinor: number): Promise<void> {
    await this.send('events.dues_refunded', charge.payerUserId, charge.groupId, {
      variables: { amount: money(amountMinor, charge.currency) },
      idempotencyKey: `dues-refunded:${charge.id}:${amountMinor}`,
    });
  }

  async payoutSent(charge: DuesChargeRow): Promise<void> {
    await this.send('events.dues_payout_sent', charge.payeeUserId, charge.groupId, {
      variables: { amount: money(minorUnits(charge.amountMinor), charge.currency) },
      idempotencyKey: `dues-payout:${charge.id}`,
    });
  }

  private async send(
    templateKey: string,
    userId: string | null,
    groupId: string,
    options: { readonly variables: Record<string, unknown>; readonly idempotencyKey: string },
  ): Promise<void> {
    if (userId === null) return;
    try {
      const group = await this.groups.contextFor(groupId);
      await this.notifications.trigger({
        templateKey,
        recipients: [{ userId }],
        variables: {
          ...options.variables,
          groupName: group?.name ?? 'Your group',
          // The seeded deep link interpolates this into `/groups/{{groupSlug}}`.
          groupSlug: group?.slug ?? '',
        },
        idempotencyKey: options.idempotencyKey,
      });
    } catch (error) {
      this.logger.error(
        `could not trigger ${templateKey}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

/** A number and an ISO code — the engine does not know the recipient's locale. */
function money(minor: number, currency: string): string {
  return `${currency} ${(minor / 100).toFixed(2)}`;
}
