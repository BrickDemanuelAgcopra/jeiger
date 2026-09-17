/**
 * An accepted challenge becomes a game (`RPS-1`, `RPS-2`; PDD §9.1; P61 ·
 * TASK-061, ADR-069).
 *
 * > Challenge (from Date Event submit)
 * >   → invitee Accept via form ─▶ game.created ─▶ notify both (Play deep link)
 *
 * ## Why a subscription, not a call
 *
 * The invitation form is cost share's, and cost share already sits *below*
 * this module: `GameService` binds a result through `RPS_BINDING`, the port
 * cost share owns. A cost-share service calling `GameService` would make the
 * two modules import each other. The answer the module rule gives is the one
 * PDD §9.1's arrow already draws — cost share announces the answer
 * (`event.participant.responded`) and the game module decides what that means
 * for a game. Cost share knows nothing about games, and this file knows nothing
 * about links, tokens or state machines.
 *
 * ## What counts as an accepted challenge
 *
 * Asked again here rather than trusted from the payload, because a message can
 * be redelivered long after it was published:
 *
 * 1. the answer was `Accepted`;
 * 2. cost share says the event is **still waiting on a game**
 *    (`RPS_BINDING.awaitsGame` — the scheme is `RPS_CHALLENGE`);
 * 3. the event is a Date Event in `PartiallyAccepted` — the state an accepted
 *    deferred event waits in (PRD §12 q236) — so a cancelled or expired event
 *    never grows a game;
 * 4. exactly one invitee remains, has accepted, and is an account; the
 *    organizer is an account. Cost share refuses to *send* a challenge to
 *    anybody else (`invitee_needs_account`), so a miss here is logged loudly.
 *
 * ## It rethrows
 *
 * Unlike the notification listeners, which log and acknowledge, a failure here
 * is left unacknowledged: the event bus reclaims it and, after its retries,
 * dead-letters it. A lost notification is a missed message; a lost game is a
 * Date Event that can never confirm. `GameService.create` is idempotent by event
 * (one game per event), so a redelivery that finds the game already made opens
 * nothing and sends nothing.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { RPS_BINDING, type RpsBindingPort } from '../../costshare/binding/rps-binding.port.js';
import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../../event/negotiation/event-negotiation.port.js';
import { GameService } from '../game.service.js';

/** Why an `Accepted` answer did not become a game. Returned for the tests; logged when odd. */
export type ChallengeSkip =
  'not_accepted' | 'no_event' | 'not_a_challenge' | 'not_waiting' | 'not_two_accounts';

@Injectable()
export class RpsChallengeListener {
  private readonly logger = new Logger(RpsChallengeListener.name);

  constructor(
    private readonly games: GameService,
    @Inject(RPS_BINDING) private readonly binding: RpsBindingPort,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
  ) {}

  @OnDomainEvent('event.participant.responded')
  async onResponded(envelope: DomainEventEnvelope): Promise<void> {
    await this.handle(envelope);
  }

  /** The handler, answering what it did. Throws when making the game failed. */
  async handle(
    envelope: DomainEventEnvelope,
  ): Promise<{ readonly gameId: string } | { readonly skipped: ChallengeSkip }> {
    const payload = (envelope.payload ?? {}) as { eventId?: unknown; status?: unknown };
    if (payload.status !== 'Accepted') return { skipped: 'not_accepted' };
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : payload.eventId;
    if (typeof eventId !== 'string') return { skipped: 'no_event' };

    if (!(await this.binding.awaitsGame(eventId))) return { skipped: 'not_a_challenge' };
    const event = await this.events.snapshot(eventId);
    if (event === undefined) return { skipped: 'no_event' };
    if (event.type !== 'date' || event.state !== 'PartiallyAccepted') {
      return { skipped: 'not_waiting' };
    }

    const invitees = event.participants.filter(
      (participant) =>
        participant.status !== 'Rejected' && participant.userId !== event.organizerUserId,
    );
    const [challengee] = invitees;
    if (
      invitees.length !== 1 ||
      challengee?.status !== 'Accepted' ||
      challengee.userId === null ||
      event.organizerUserId === null
    ) {
      // Cost share refuses to send a challenge that could end here, so this is
      // a row changed behind its back. Ids only — never a name or an address.
      this.logger.error(
        `event ${eventId} accepted a challenge but is not two accounts; no game was created`,
      );
      return { skipped: 'not_two_accounts' };
    }

    const game = await this.games.create({
      eventId,
      challengerId: event.organizerUserId,
      challengeeId: challengee.userId,
    });
    return { gameId: game.id };
  }
}
