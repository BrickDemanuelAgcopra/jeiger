/**
 * The organizer response console — `GET /events/:eventId/responses` (`CS-6`;
 * feature map §12 "Organizer notified of each response; Approve / Reject
 * counter-proposal"; ADR-055 §7).
 *
 * One row per participant: where they stand, their share, whether a link is
 * outstanding, and every round they opened with its proposal and how it ended —
 * so the console can put Approve / Reject on the one `pendingRoundId` and show
 * the history beneath it. Counts by status head the table.
 *
 * **The organizer's only.** Anybody else — a participant included — gets the
 * 404 an event that does not exist gets: the rounds are other people's
 * proposals. **No account id leaves**: `decided_by` is not in the view, only
 * whether and when a round was decided; a link is `linkOpen`, never its hash.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  EVENT_PARTICIPANT_STATUSES,
  type CostShareEventType,
  type EventParticipantStatus,
  type EventResponsesView,
  type ParticipantResponse,
} from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
  type NegotiationSnapshot,
} from '../../event/negotiation/event-negotiation.port.js';
import { CostShareStore } from '../cost-share.store.js';
import { InvitationContentService } from '../invitations/invitation-content.service.js';
import { isNegotiable, notFound } from '../negotiation/negotiation.service.js';

@Injectable()
export class EventResponsesService {
  constructor(
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
    private readonly store: CostShareStore,
    private readonly content: InvitationContentService,
  ) {}

  async view(userId: string, eventId: string): Promise<EventResponsesView> {
    const event = await this.events.snapshot(eventId);
    if (
      event === undefined ||
      !isNegotiable(event) ||
      !(await this.events.editableBy(userId, eventId))
    ) {
      throw notFound();
    }
    return this.present(eventId, event);
  }

  /**
   * The same view for §40's Cost-Share Proposals console (P55).
   *
   * The organizer check is the *only* difference, which is why this is a second
   * entry point onto one builder rather than a second builder: an administrator
   * reviewing a disputed negotiation and the organizer living through it should
   * be reading the same rounds in the same order, and two presenters would be
   * two chances for one of them to be wrong.
   *
   * What it does **not** relax is what the view carries. `decided_by` still
   * never leaves and a link is still `linkOpen` rather than its hash — an
   * administrator has more reason to see the history and no more reason to hold
   * a live invitation credential.
   *
   * The caller is `@AdminOnly()` + `permission.community.read`; this method
   * takes no principal because it applies no rule of its own.
   */
  async adminView(eventId: string): Promise<EventResponsesView> {
    const event = await this.events.snapshot(eventId);
    if (event === undefined || !isNegotiable(event)) throw notFound();
    return this.present(eventId, event);
  }

  private async present(
    eventId: string,
    event: NegotiationSnapshot & { readonly type: CostShareEventType },
  ): Promise<EventResponsesView> {
    const [rounds, terms] = await Promise.all([
      this.store.roundsForEvent(eventId),
      this.store.termsFor(eventId),
    ]);

    const venueIds = [
      ...new Set(
        rounds.flatMap((round) => (round.proposedVenueId === null ? [] : [round.proposedVenueId])),
      ),
    ];
    const venues = new Map(
      await Promise.all(venueIds.map(async (id) => [id, await this.content.venueOf(id)] as const)),
    );

    const counts = Object.fromEntries(
      EVENT_PARTICIPANT_STATUSES.map((status) => [status, 0]),
    ) as Record<EventParticipantStatus, number>;
    const participants: ParticipantResponse[] = event.participants.map((participant) => {
      counts[participant.status] += 1;
      const own = rounds.filter((round) => round.participantId === participant.id);
      return {
        participantId: participant.id,
        name: participant.name,
        status: participant.status,
        sharePct: participant.sharePct,
        respondedAt: participant.respondedAt?.toISOString() ?? null,
        linkOpen: participant.hasInviteToken && participant.inviteTokenUsedAt === null,
        roundsUsed: own.length,
        pendingRoundId: own.find((round) => round.status === 'pending')?.id ?? null,
        rounds: own.map((round) => ({
          id: round.id,
          roundNo: round.roundNo,
          status: round.status,
          proposedPct: round.proposedPct,
          proposedStartsAt: round.proposedStartsAt?.toISOString() ?? null,
          proposedVenue:
            round.proposedVenueId === null
              ? null
              : (venues.get(round.proposedVenueId) ?? {
                  id: round.proposedVenueId,
                  name: 'Unknown venue',
                }),
          createdAt: round.createdAt.toISOString(),
          expiresAt: round.expiresAt.toISOString(),
          decidedAt: round.decidedAt?.toISOString() ?? null,
        })),
      };
    });

    return {
      eventId,
      eventType: event.type,
      state: event.state,
      scheme: terms?.schemeCode ?? null,
      inviteExpiresAt: event.inviteExpiresAt?.toISOString() ?? null,
      maxRounds: event.maxRounds,
      counts,
      participants,
    };
  }
}
