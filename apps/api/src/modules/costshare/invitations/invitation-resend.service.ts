/**
 * The organizer's **re-send** — `POST /events/:eventId/participants/:participantId/resend`
 * (`CS-4`, `CS-6`; PDD §8.4; PRD §12 q242, q312).
 *
 * q242 left "a per-participant resend (mint a new token, replacing the hash)"
 * open, and P53's response console needs it: an email that bounced, an SMS
 * that never arrived, a link somebody deleted. It is the operation P47's
 * re-invitation already performs, without a decision attached:
 *
 * - **only somebody who can still answer** — a participant `Invited` on an
 *   event that is neither a draft, nor terminal, nor past `invite_expires_at`.
 *   A counter-proposal waiting on the organizer is decided, not re-sent; an
 *   answer is final. Anything else is a 409 `illegal_transition` (410 once
 *   expired), in the negotiation's own vocabulary;
 * - **a fresh link replaces the old one.** The previous token's hash is
 *   overwritten in the same locked write, so a link that leaked is dead the
 *   moment the organizer re-sends — which is also why this does not simply
 *   re-deliver the old link (only its hash exists);
 * - **the window does not move.** Re-sending restates the terms already sent;
 *   it is not a step that asks for something new, so `invite_expires_at` and
 *   the expiry job stand (unlike a rejection's new round, q252);
 * - **no transition row**, because no state moves, and no funnel step.
 *
 * Like every negotiation write: event row lock through `EVENT_NEGOTIATION`,
 * participant and window re-read under it, the link handed to the dispatcher
 * **after commit**, and a failed enqueue logged by the dispatcher rather than
 * thrown.
 */

import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  isTerminalEventState,
  type InvitationResend,
  type InvitationResendResult,
} from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareRejectedError } from '../costshare-errors.js';
import {
  assertKind,
  illegal,
  invitationExpired,
  isNegotiable,
  NegotiationService,
  notFound,
  type NegotiationActor,
} from '../negotiation/negotiation.service.js';
import { InvitationDispatcher, type IssuedInvitation } from './invitation-dispatcher.service.js';
import { mintInvitationToken } from './invitation-token.js';

@Injectable()
export class InvitationResendService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly negotiation: NegotiationService,
    private readonly invitations: InvitationDispatcher,
  ) {}

  async resend(
    actor: NegotiationActor,
    eventId: string,
    participantId: string,
    input: InvitationResend,
  ): Promise<InvitationResendResult> {
    const unlocked = await this.events.snapshot(eventId);
    if (
      unlocked === undefined ||
      !isNegotiable(unlocked) ||
      !(await this.events.editableBy(actor.userId, eventId))
    ) {
      throw notFound();
    }
    assertKind(unlocked, input.eventType);

    const issued = await this.dataSource.transaction(async (manager) => {
      const event = await this.events.lockForNegotiation(eventId, manager);
      if (event === undefined || !isNegotiable(event)) throw notFound();
      assertResendable(event, participantId, new Date());
      const minted = mintInvitationToken();
      await this.events.applyNegotiation(
        eventId,
        {
          participants: [
            { id: participantId, inviteTokenHash: minted.hash, inviteTokenUsedAt: null },
          ],
        },
        manager,
      );
      return {
        invitation: { participantId, token: minted.token, hash: minted.hash },
        expiresAt: event.inviteExpiresAt,
      };
    });

    await this.dispatch(eventId, issued.invitation);
    return {
      eventId,
      participantId,
      inviteExpiresAt: issued.expiresAt?.toISOString() ?? null,
    };
  }

  private async dispatch(eventId: string, invitation: IssuedInvitation): Promise<void> {
    const [snapshot, view] = await Promise.all([
      this.events.snapshot(eventId),
      this.negotiation.viewForParticipant(eventId).catch(() => undefined),
    ]);
    if (snapshot !== undefined && view !== undefined) {
      await this.invitations.dispatch(snapshot, view, [invitation]);
    }
  }
}

/**
 * Whether this participant's invitation may be re-sent now. Throws the
 * refusal: 404 for somebody not on the event, 410 once the invitations have
 * expired, 409 for any other state that takes no answer.
 */
export function assertResendable(
  event: NegotiationSnapshot,
  participantId: string,
  now: Date,
): void {
  const participant = event.participants.find((row) => row.id === participantId);
  if (participant === undefined) throw notFound('No such participant.');
  if (event.state === 'Draft') {
    throw illegal('The invitations have not been sent yet.', { state: event.state });
  }
  if (invitationExpired(event, now)) {
    throw new CostShareRejectedError('invitation_expired', 'These invitations have expired.', {
      expiresAt: event.inviteExpiresAt?.toISOString() ?? null,
    });
  }
  if (isTerminalEventState(event.state)) {
    throw illegal(`A ${event.state} event takes no answers.`, { state: event.state });
  }
  if (participant.status !== 'Invited') {
    throw illegal('Only somebody who has not answered can be sent the invitation again.', {
      status: participant.status,
    });
  }
}
