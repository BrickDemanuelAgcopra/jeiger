/**
 * Everything the RSVP module tells anybody (`RSVP-1`; feature map §14, §32
 * "RSVP confirm", "reminder", "update", "cancel").
 *
 * | Template | To | When |
 * |---|---|---|
 * | `events.rsvp_confirmed` | the attendee | a Yes or Maybe is recorded, by them or an organizer |
 * | `events.reminder` | Yes (and Maybe with `rsvp.remind_maybe`) | each `rsvp.reminder_offsets_minutes` before the start |
 * | `events.updated` | Yes and Maybe | `event.updated` with a details or schedule change |
 * | `events.cancelled` | Yes and Maybe | `event.cancelled` |
 * | `events.waitlist_promoted` | the promoted person | a freed place is offered to them (P86a) |
 * | `events.waitlist_expired` | the person whose offer lapsed | their held place went back to the queue (P86a) |
 * | `events.ticket_purchased` | the buyer | their ticket order was paid for (P86b) |
 * | `events.ticket_refunded` | the buyer | their ticket order was refunded (P86b) |
 * | `events.ticket_payout_sent` | the organizer | the event's takings were transferred (P86b) |
 *
 * `events.saved_event_updated` is not here: saving an event is P49's (q265).
 * There is no `events.waitlist_joined`: joining is a synchronous act with a
 * response body carrying the position, so a message about it is one nobody
 * needs.
 *
 * The two waitlist notices are sent **per recipient** — one trigger each, each
 * enqueued on its own — because their sentences differ (one carries a deadline
 * the other does not) and because one failure must not silence the other (the
 * P60 rule).
 *
 * **Every trigger carries an idempotency key** naming what it is about and the
 * instant that made it true, so a retried request or a redelivered domain event
 * sends once. **A failed trigger is logged, never thrown**: the RSVP has
 * committed, and a notification engine that is unwell must not turn a recorded
 * Yes into an error.
 *
 * `startsAt` is an ISO instant, rendered as given (the reason `event-copy.ts`
 * gives: formatting in the recipient's zone is P49's calendar work).
 */

import { Injectable, Logger } from '@nestjs/common';

import { NotificationsService } from '../../notification/notifications.service.js';
import type { EventRsvpFacts } from '../../event/rsvps/event-rsvps.port.js';
import type { RsvpRow, WaitlistEntryRow } from '../entities/rsvp.entity.js';
import type { TicketOrderRow } from '../tickets/ticket.entity.js';
import { eventMoneyPath, eventPath } from '../rsvp.types.js';

@Injectable()
export class RsvpNotifier {
  private readonly logger = new Logger(RsvpNotifier.name);

  constructor(private readonly notifications: NotificationsService) {}

  async confirmed(rsvp: RsvpRow, facts: EventRsvpFacts): Promise<void> {
    await this.send('events.rsvp_confirmed', [rsvp.userId], {
      variables: {
        ...baseVariables(facts),
        response: rsvp.status === 'going' ? 'Yes' : 'Maybe',
        guests: rsvp.guests,
      },
      idempotencyKey: `rsvp-confirmed:${rsvp.id}:${rsvp.status}:${rsvp.guests}:${rsvp.updatedAt.getTime()}`,
    });
  }

  async reminder(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    offsetMinutes: number,
  ): Promise<void> {
    await this.send('events.reminder', userIds, {
      variables: baseVariables(facts),
      idempotencyKey: `rsvp-reminder:${facts.eventId}:${facts.startsAt?.getTime() ?? 0}:${offsetMinutes}`,
    });
  }

  /** `envelopeId` is the domain event's id: one notice per delivery of one change. */
  async eventUpdated(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    envelopeId: string,
  ): Promise<void> {
    await this.send('events.updated', userIds, {
      variables: baseVariables(facts),
      idempotencyKey: `rsvp-event-updated:${envelopeId}`,
    });
  }

  async eventCancelled(
    facts: EventRsvpFacts,
    userIds: readonly string[],
    envelopeId: string,
  ): Promise<void> {
    await this.send('events.cancelled', userIds, {
      variables: { ...baseVariables(facts), reason: facts.cancelReason ?? '' },
      idempotencyKey: `rsvp-event-cancelled:${envelopeId}`,
    });
  }

  /**
   * A freed place is being held for this person until `claimBy`.
   *
   * The copy says **minutes**, not a clock time: the engine does not know the
   * recipient's time zone (the P60 rule). `claimBy` travels beside it for a
   * client that does.
   */
  async waitlistPromoted(
    facts: EventRsvpFacts,
    entry: WaitlistEntryRow,
    claimWindowMinutes: number,
  ): Promise<void> {
    await this.send('events.waitlist_promoted', [entry.userId], {
      variables: {
        ...baseVariables(facts),
        claimBy: entry.claimExpiresAt?.toISOString() ?? '',
        claimWindowMinutes,
      },
      // The offer instant, so a re-offer after a lapse is a new message and a
      // redelivered pass is not.
      idempotencyKey: `rsvp-waitlist-offer:${entry.id}:${entry.offeredAt?.getTime() ?? 0}`,
    });
  }

  /** The window closed without an answer, and somebody else has the place now. */
  async waitlistExpired(facts: EventRsvpFacts, entry: WaitlistEntryRow): Promise<void> {
    await this.send('events.waitlist_expired', [entry.userId], {
      variables: baseVariables(facts),
      idempotencyKey: `rsvp-waitlist-expired:${entry.id}:${entry.offeredAt?.getTime() ?? 0}`,
    });
  }

  /*
   * ----------------------------------------------------------- P86b · RSVP-4
   *
   * Three notices about money, and the idempotency key of each carries the
   * instant that made it true — so a redelivered `ticket.payment.updated`, the
   * settle job and the buyer's own read of their order between them send one
   * message.
   *
   * **No code and no link carrying one.** The QR is P86a's rotating bearer
   * credential, minted when the person asks for it on their ticket page; a
   * receipt that carried one would put a credential in a mailbox and in an
   * `inbox_items` row (ADR-054, and P85d's rule about what a push may carry).
   */

  async ticketPurchased(facts: EventRsvpFacts, order: TicketOrderRow): Promise<void> {
    if (order.buyerUserId === null) return;
    await this.send('events.ticket_purchased', [order.buyerUserId], {
      variables: {
        ...baseVariables(facts),
        quantity: order.quantity,
        total: money(order.totalMinor, order.currency),
      },
      idempotencyKey: `ticket-purchased:${order.id}`,
    });
  }

  async ticketRefunded(
    facts: EventRsvpFacts,
    order: TicketOrderRow,
    refundedMinor: number,
  ): Promise<void> {
    if (order.buyerUserId === null) return;
    await this.send('events.ticket_refunded', [order.buyerUserId], {
      variables: {
        ...baseVariables(facts),
        amount: money(String(refundedMinor), order.currency),
        reason: 'Your order was refunded.',
      },
      idempotencyKey: `ticket-refunded:${order.id}:${refundedMinor}`,
    });
  }

  async ticketPayoutSent(
    facts: EventRsvpFacts,
    organizerId: string,
    amountMinor: number,
    currency: string,
  ): Promise<void> {
    await this.send('events.ticket_payout_sent', [organizerId], {
      variables: {
        ...baseVariables(facts),
        amount: money(String(amountMinor), currency),
        moneyUrl: eventMoneyPath(facts.eventId),
      },
      idempotencyKey: `ticket-payout:${facts.eventId}:${amountMinor}`,
    });
  }

  private async send(
    templateKey: string,
    userIds: readonly string[],
    options: { readonly variables: Record<string, unknown>; readonly idempotencyKey: string },
  ): Promise<void> {
    if (userIds.length === 0) return;
    try {
      await this.notifications.trigger({
        templateKey,
        recipients: userIds.map((userId) => ({ userId })),
        variables: options.variables,
        idempotencyKey: options.idempotencyKey,
      });
    } catch (error) {
      this.logger.error(
        `could not trigger ${templateKey} for ${userIds.length} attendee(s): ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

/**
 * Minor units as the copy renders them.
 *
 * Deliberately not localised: the engine does not know the recipient's locale,
 * and the P60 rule about clock times applies to money too — a number and its
 * ISO code is a thing every reader can act on, where a guessed thousands
 * separator is not.
 */
function money(minor: string, currency: string): string {
  const value = Number.parseInt(minor, 10);
  const amount = Number.isFinite(value) ? value : 0;
  return `${currency} ${(amount / 100).toFixed(2)}`;
}

function baseVariables(facts: EventRsvpFacts): Record<string, unknown> {
  return {
    eventTitle: facts.title ?? 'An event',
    startsAt: facts.startsAt?.toISOString() ?? '',
    // `eventId` is what the seeded `deep_link_tpl` interpolates into a path
    // (`EVENT_DEEP_LINK_TEMPLATE`). `eventUrl` is the older variable four P48
    // templates still use as a whole-URL deep link, which
    // `DeepLinkTemplateSchema` reads as no link at all — PRD §12 q541's list,
    // which only shrinks.
    eventId: facts.eventId,
    eventUrl: eventPath(facts.eventId),
  };
}
