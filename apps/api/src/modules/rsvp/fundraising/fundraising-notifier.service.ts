/**
 * Everything fundraising tells anybody (`RSVP-5`; feature map §14 row 6, §32
 * Events; P103b).
 *
 * | Template | To | When |
 * |---|---|---|
 * | `events.donation_received` | the donor | a gift settled — their receipt |
 * | `events.donation_refunded` | the donor | a gift went back |
 * | `events.pledge_reminder` | the pledger | `fundraising.pledge_reminder_hours` before the deadline |
 * | `events.fundraising_payout_sent` | the organizer | the campaign's gifts were transferred |
 *
 * `DuesNotifier`'s rules: every trigger carries an idempotency key naming what
 * it is about, and **a failed trigger is logged, never thrown** — the money has
 * moved, and an unwell notification engine must not turn a recorded payment
 * into an error. The event's title is read through `EVENT_RSVPS`.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { minorUnits } from '../tickets/ticket.store.js';
import type { DonationRow, FundraisingCampaignRow, PledgeRow } from './fundraising.entity.js';

@Injectable()
export class FundraisingNotifier {
  private readonly logger = new Logger(FundraisingNotifier.name);

  constructor(
    private readonly notifications: NotificationsService,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
  ) {}

  async received(donation: DonationRow): Promise<void> {
    await this.send('events.donation_received', donation.donorUserId, donation.eventId, {
      variables: { amount: money(minorUnits(donation.totalMinor), donation.currency) },
      idempotencyKey: `donation-received:${donation.id}`,
    });
  }

  async refunded(donation: DonationRow, amountMinor: number): Promise<void> {
    await this.send('events.donation_refunded', donation.donorUserId, donation.eventId, {
      variables: { amount: money(amountMinor, donation.currency) },
      idempotencyKey: `donation-refunded:${donation.id}:${amountMinor}`,
    });
  }

  async pledgeReminder(pledge: PledgeRow, deadline: Date): Promise<void> {
    await this.send('events.pledge_reminder', pledge.pledgerUserId, pledge.eventId, {
      variables: {
        amount: money(minorUnits(pledge.amountMinor), pledge.currency),
        deadline: deadline.toISOString(),
      },
      idempotencyKey: `pledge-reminder:${pledge.id}:${deadline.getTime()}`,
    });
  }

  async payoutSent(
    campaign: FundraisingCampaignRow,
    organizerId: string,
    amountMinor: number,
  ): Promise<void> {
    await this.send('events.fundraising_payout_sent', organizerId, campaign.eventId, {
      variables: { amount: money(amountMinor, campaign.currency) },
      idempotencyKey: `fundraising-payout:${campaign.id}`,
    });
  }

  private async send(
    templateKey: string,
    userId: string | null,
    eventId: string,
    options: { readonly variables: Record<string, unknown>; readonly idempotencyKey: string },
  ): Promise<void> {
    if (userId === null) return;
    try {
      const facts = await this.events.factsFor(eventId);
      await this.notifications.trigger({
        templateKey,
        recipients: [{ userId }],
        variables: {
          ...options.variables,
          // The seeded deep link interpolates this into `/events/{{eventId}}`.
          eventId,
          eventTitle: facts?.title ?? 'the campaign',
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
