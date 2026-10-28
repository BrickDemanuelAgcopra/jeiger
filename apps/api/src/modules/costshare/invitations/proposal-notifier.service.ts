/**
 * The notifications of the renegotiation loop (`CS-6`, `NOT-2`; PDD §8.2, §12;
 * ADR-055 §6).
 *
 * > "notifications for each step" — the P47 prompt
 *
 * | step | to | template | what it says |
 * |---|---|---|---|
 * | organizer approves | the proposer | `new.event_decision` | "Olivia approved your proposal" |
 * | organizer rejects, rounds remain | the proposer | `new.event_decision` (+ a fresh `new.event_invitation` from the dispatcher) | "…declined your proposal — you can answer again" |
 * | organizer rejects, last round | the proposer | `new.event_decision` | "…declined your proposal, and no rounds remain" |
 * | time or venue changed | other accepted participants | `new.event_decision` | "…changed the time or place" |
 * | round lapses | the proposer and the organizer | `new.event_decision` | both sides of "nobody decided in time" |
 * | event expires | the organizer | `new.event_decision` | "The invitations expired…" |
 * | TASK-211: an RPS payment answer | the other person (both, on a cancel) | `new.event_decision` | "Sam confirmed they will pay for the date" |
 *
 * `new.event_decision` already serves both directions (PRD §12 q245): the
 * sentence is composed here and the template never branches on a status. A
 * counter-proposal reaches the organizer through P46's
 * `InvitationRespondedListener`; a re-invitation is P46's `InvitationDispatcher`
 * with a newly minted link.
 *
 * Called **after commit**, and **never throws** — the `InvitationDispatcher`
 * rule. Every trigger is keyed on the round (or the event and its expiry), so a
 * retried job enqueues nothing twice. Addresses are opened from `CONTACT_VAULT`
 * by the event module for the send and never logged here.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { EventState } from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../../event/negotiation/event-negotiation.port.js';
import type { NotificationRecipient } from '../../notification/notification.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { InvitationContentService } from './invitation-content.service.js';
import { STATE_TEXT } from './invitation-responded.listener.js';

export const DECISION_TEMPLATE = 'new.event_decision';

export type ProposalOutcome = 'approved' | 'rejected_new_round' | 'rejected_final';

export const DECISION_SENTENCE: Readonly<Record<ProposalOutcome, string>> = {
  approved: 'approved your proposal',
  rejected_new_round: 'declined your proposal — you can answer the invitation again',
  rejected_final: 'declined your proposal, and no rounds remain',
};

interface EventContext {
  readonly organizerUserId: string | null;
  readonly organizerName: string;
  readonly eventTitle: string;
}

type NamedRecipient = NotificationRecipient & { readonly displayName: string };

@Injectable()
export class ProposalNotifier {
  private readonly logger = new Logger(ProposalNotifier.name);

  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly content: InvitationContentService,
    private readonly notifications: NotificationsService,
  ) {}

  /**
   * The organizer decided a round. `scheduleChangedFor` are other participants
   * whose acceptance stands but whose event moved in time or place.
   */
  async decided(input: {
    readonly eventId: string;
    readonly roundId: string;
    readonly participantId: string;
    readonly outcome: ProposalOutcome;
    readonly state: EventState;
    readonly scheduleChangedFor: readonly string[];
  }): Promise<void> {
    await this.safely(`decision on round ${input.roundId}`, async () => {
      const context = await this.context(input.eventId);
      if (context === undefined) return;
      const ids = [input.participantId, ...input.scheduleChangedFor];
      const recipients = await this.participantRecipients(input.eventId, ids);
      for (const participantId of ids) {
        const recipient = recipients.get(participantId);
        if (recipient === undefined) continue;
        const proposer = participantId === input.participantId;
        // Sequential: one Redis round trip each, and the list is short.
        // oxlint-disable-next-line no-await-in-loop
        await this.send(input.eventId, context, recipient, {
          actorName: context.organizerName,
          decision: proposer ? DECISION_SENTENCE[input.outcome] : 'changed the time or place',
          state: input.state,
          key: proposer
            ? `proposal:${input.roundId}:decision`
            : `proposal:${input.roundId}:schedule:${participantId}`,
        });
      }
    });
  }

  /** Nobody decided a round in time: both sides hear. */
  async roundExpired(input: {
    readonly eventId: string;
    readonly roundId: string;
    readonly participantId: string;
    readonly state: EventState;
  }): Promise<void> {
    await this.safely(`expiry of round ${input.roundId}`, async () => {
      const context = await this.context(input.eventId);
      if (context === undefined) return;
      const recipients = await this.participantRecipients(input.eventId, [input.participantId]);
      const proposer = recipients.get(input.participantId);
      if (proposer !== undefined) {
        await this.send(input.eventId, context, proposer, {
          actorName: context.organizerName,
          decision: 'did not answer your proposal in time, so it lapsed',
          state: input.state,
          key: `proposal:${input.roundId}:expired:participant`,
        });
      }
      if (context.organizerUserId !== null) {
        await this.send(
          input.eventId,
          context,
          { userId: context.organizerUserId },
          {
            actorName: proposer?.displayName ?? 'A participant',
            decision: 'proposed changes that lapsed without your decision',
            state: input.state,
            key: `proposal:${input.roundId}:expired:organizer`,
          },
        );
      }
    });
  }

  /** The event's invitations expired (`invite_expired`): the organizer hears. */
  async eventExpired(eventId: string, expiresAt: string): Promise<void> {
    await this.safely(`expiry of ${eventId}`, async () => {
      const context = await this.context(eventId);
      if (context === undefined || context.organizerUserId === null) return;
      await this.send(
        eventId,
        context,
        { userId: context.organizerUserId },
        {
          actorName: 'The invitations',
          decision: 'expired before everyone answered',
          state: 'Expired',
          key: `event:${eventId}:expired:${expiresAt}`,
        },
      );
    });
  }

  /**
   * TASK-211 · `RPS-5`: somebody answered a question about who pays after a
   * game, or the loser cancelled the date. `actorUserId` is who acted; each
   * recipient reads `decision` after the actor's name, or after "You" when the
   * recipient is the actor. Keyed by the caller, once per question answered.
   */
  async rpsPayment(input: {
    readonly eventId: string;
    readonly actorUserId: string;
    readonly recipientUserIds: readonly string[];
    readonly decision: string;
    readonly stateText: string;
    readonly key: string;
  }): Promise<void> {
    await this.safely(`rps payment answer on ${input.eventId}`, async () => {
      const context = await this.context(input.eventId);
      if (context === undefined) return;
      const actorName = await this.content.nameOf(input.actorUserId, 'The other person');
      for (const userId of input.recipientUserIds) {
        // oxlint-disable-next-line no-await-in-loop
        await this.notifications.trigger({
          templateKey: DECISION_TEMPLATE,
          recipients: [{ userId }],
          variables: {
            eventId: input.eventId,
            eventTitle: context.eventTitle,
            actorName: userId === input.actorUserId ? 'You' : actorName,
            decision: input.decision,
            stateText: input.stateText,
          },
          idempotencyKey: `${input.key}:${userId}`,
        });
      }
    });
  }

  /*
   * --------------------------------------------------------------- internal
   */

  private async context(eventId: string): Promise<EventContext | undefined> {
    const event = await this.events.snapshot(eventId);
    if (event === undefined) return undefined;
    const [organizerName, facts] = await Promise.all([
      this.content.nameOf(event.organizerUserId, 'The organizer'),
      this.events.invitationFacts(eventId),
    ]);
    return {
      organizerUserId: event.organizerUserId,
      organizerName,
      eventTitle: facts?.title ?? 'your event',
    };
  }

  private async participantRecipients(
    eventId: string,
    participantIds: readonly string[],
  ): Promise<Map<string, NamedRecipient>> {
    const contacts = await this.events.invitationContacts(eventId, participantIds);
    return new Map(
      contacts.map((contact): [string, NamedRecipient] => [
        contact.participantId,
        {
          ...(contact.userId === null ? {} : { userId: contact.userId }),
          ...(contact.email === null ? {} : { email: contact.email }),
          ...(contact.phone === null ? {} : { phone: contact.phone }),
          displayName: contact.name,
        },
      ]),
    );
  }

  private async send(
    eventId: string,
    context: EventContext,
    recipient: NotificationRecipient,
    message: {
      readonly actorName: string;
      readonly decision: string;
      readonly state: EventState;
      readonly key: string;
    },
  ): Promise<void> {
    await this.notifications.trigger({
      templateKey: DECISION_TEMPLATE,
      recipients: [recipient],
      variables: {
        eventId,
        eventTitle: context.eventTitle,
        actorName: message.actorName,
        decision: message.decision,
        stateText: STATE_TEXT[message.state] ?? '',
      },
      idempotencyKey: message.key,
    });
  }

  private async safely(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.error(
        `could not notify the ${what}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
