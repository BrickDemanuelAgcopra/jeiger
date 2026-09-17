/**
 * PDD §8.4's "each response emits `event.participant.responded` → organizer
 * notification", as a subscription (`CS-5`, `CS-6`, `NOT-2`; ADR-054).
 *
 * | participant's new status | template | what it says |
 * |---|---|---|
 * | `Accepted` | `new.event_decision` | "Sam accepted the invitation" + where the event stands |
 * | `Rejected` | `new.event_decision` | "Sam declined the invitation" + where the event stands |
 * | `CounterProposed` | `new.event_counter_proposal` | what the round proposes |
 * | `Rejected`, RPS Challenge | `new.rps_declined` | "Sam declined your challenge: the date is cancelled" |
 *
 * P61 (`RPS-1`): a declined **challenge** is told with its own copy, because
 * PDD §9.1 draws "invitee Reject ─▶ event.cancelled ─▶ notify organizer" and a
 * Date Event has one invitee, so the decline *is* the cancellation. The scheme
 * is read from `event_cost_shares`, this module's own table. An accepted
 * challenge still sends `new.event_decision`: the game module tells both players
 * the match has started (`new.rps_accepted`) once it exists.
 *
 * The domain event carries ids and the new state only (`CostShareEvents`), so
 * the facts are asked for here: the event and the participant's name through
 * `EVENT_NEGOTIATION`, the organizer's display name is not needed (they are the
 * recipient), the round from `proposal_rounds`, a proposed venue's name from
 * `VenueService`.
 *
 * **Idempotent by the envelope id**, which is the notification's idempotency
 * key: a redelivered message enqueues nothing new. **It never rethrows**, the
 * `CostShareCancelListener` rule — a throw leaves the message pending and
 * redelivered behind a failure that will not change. Addresses are never
 * involved: the organizer is a `userId` recipient.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, EventParticipantStatus, EventState } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../../event/negotiation/event-negotiation.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { CostShareStore } from '../cost-share.store.js';
import { InvitationContentService } from './invitation-content.service.js';

/** Where the event stands, as a sentence. Shared with P47's `ProposalNotifier`. */
export const STATE_TEXT: Readonly<Record<EventState, string>> = {
  Draft: 'The invitations have not been sent yet.',
  Sent: 'Waiting for the other answers.',
  PartiallyAccepted: 'Some people have accepted; waiting for the rest.',
  Confirmed: 'Everyone is in: the event is confirmed.',
  Cancelled: 'Nobody accepted, so the event is cancelled.',
  Expired: 'The invitations have expired.',
};

/** P61: `PartiallyAccepted` under the RPS Challenge means the match decides the rest. */
export const CHALLENGE_ACCEPTED_TEXT =
  'The challenge is accepted: the Rock-Paper-Scissors match decides who pays.';

@Injectable()
export class InvitationRespondedListener {
  private readonly logger = new Logger(InvitationRespondedListener.name);

  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly store: CostShareStore,
    private readonly content: InvitationContentService,
    private readonly notifications: NotificationsService,
  ) {}

  @OnDomainEvent('event.participant.responded')
  async onResponded(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as {
      eventId?: unknown;
      participantId?: unknown;
      status?: unknown;
      state?: unknown;
    };
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : payload.eventId;
    if (typeof eventId !== 'string' || typeof payload.participantId !== 'string') {
      this.logger.error(`${envelope.name} ${envelope.id} names no event or participant; ignored`);
      return;
    }
    try {
      await this.notify(
        envelope.id,
        eventId,
        payload.participantId,
        payload.status as EventParticipantStatus,
        payload.state as EventState,
      );
    } catch (error) {
      this.logger.error(
        `could not tell the organizer of ${eventId} about participant ${payload.participantId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async notify(
    envelopeId: string,
    eventId: string,
    participantId: string,
    status: EventParticipantStatus,
    state: EventState,
  ): Promise<void> {
    const event = await this.events.snapshot(eventId);
    const participant = event?.participants.find((candidate) => candidate.id === participantId);
    if (event === undefined || participant === undefined || event.organizerUserId === null) return;

    const facts = await this.events.invitationFacts(eventId);
    const eventTitle = facts?.title ?? 'your event';
    const recipients = [{ userId: event.organizerUserId }];
    const idempotencyKey = `responded:${envelopeId}`;

    if (status === 'CounterProposed') {
      const round = await this.store.latestRound(participantId);
      if (round === undefined) return;
      const venue = await this.content.venueOf(round.proposedVenueId);
      const parts = [
        round.proposedPct === null ? null : `a ${round.proposedPct}% share`,
        round.proposedStartsAt === null ? null : `starting ${round.proposedStartsAt.toISOString()}`,
        venue === null ? null : `at ${venue.name}`,
      ].filter((part): part is string => part !== null);
      await this.notifications.trigger({
        templateKey: 'new.event_counter_proposal',
        recipients,
        variables: {
          eventId,
          eventTitle,
          participantName: participant.name,
          proposal: `Round ${round.roundNo}: ${parts.join(', ')}.`,
        },
        idempotencyKey,
      });
      return;
    }

    if (status !== 'Accepted' && status !== 'Rejected') return;
    const challenge = (await this.store.termsFor(eventId))?.schemeCode === 'RPS_CHALLENGE';
    if (challenge && status === 'Rejected') {
      await this.notifications.trigger({
        templateKey: 'new.rps_declined',
        recipients,
        variables: { eventId, eventTitle, challengeeName: participant.name },
        idempotencyKey,
      });
      return;
    }
    await this.notifications.trigger({
      templateKey: 'new.event_decision',
      recipients,
      variables: {
        eventId,
        eventTitle,
        actorName: participant.name,
        decision: status === 'Accepted' ? 'accepted the invitation' : 'declined the invitation',
        // An accepted challenge is not "waiting for the rest": it waits for the match.
        stateText:
          challenge && status === 'Accepted' ? CHALLENGE_ACCEPTED_TEXT : (STATE_TEXT[state] ?? ''),
      },
      idempotencyKey,
    });
  }
}
