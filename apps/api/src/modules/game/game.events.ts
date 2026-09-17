/**
 * What the rest of the platform hears about a game (PDD §9.1, §9.2).
 *
 * Three of the names are already in `DOMAIN_EVENT_NAMES`: `game.created`,
 * `rps.cycle_opened` and `rps.result`. P60 turns the first two into
 * notifications and countdown reminders; settlement (P77) consumes the third,
 * which is the chain `domain-events.ts` describes — `rps.result` →
 * `event.confirmed` → settlement.
 *
 * **A publish failure never fails the move.** `CostShareEvents` takes the same
 * posture for the same reason: the authoritative state is already committed in
 * PostgreSQL, and a Redis blip must not roll back a decided match. What is lost
 * is a notification, and the row still says what happened.
 *
 * **The fallback has no domain event.** PDD §9.2 asks for a notification, not
 * for an event, and `DOMAIN_EVENT_NAMES` is a closed catalogue; adding a name
 * nothing consumes would be inventing a contract. The notification goes through
 * `new.rps_fallback`, and `event.confirmed` — which cost-share publishes when
 * the binding lands — is what actually tells settlement the money is decided.
 *
 * **`new.rps_fallback` is not in PDD §12's trigger family**, and was added to
 * the catalogue rather than borrowed from it (PRD §12 q335): sending
 * `new.rps_result` for a match that produced no result would be a false
 * statement to the two people who are about to pay for the date. Both players
 * are told, because the fallback changes what each of them owes.
 *
 * Like the publishes, the trigger runs inside the caller's transaction — the
 * last thing before it commits. `NotificationsService.trigger` enqueues and
 * returns, and the idempotency key is the game, so the redelivered sweep that
 * reaches an already-fallen-back game enqueues nothing new.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RpsFallbackReason } from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../event/negotiation/event-negotiation.port.js';
import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { NotificationsService } from '../notification/notifications.service.js';
import type { RpsGameRow } from './entities/rps-game.entity.js';

@Injectable()
export class GameEvents {
  private readonly logger = new Logger(GameEvents.name);

  constructor(
    private readonly bus: EventBusPublisher,
    private readonly notifications: NotificationsService,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
  ) {}

  async created(game: RpsGameRow): Promise<void> {
    await this.publish('game.created', game, {
      eventId: game.eventId,
      challengerId: game.challengerId,
      challengeeId: game.challengeeId,
      bestOf: game.bestOf,
    });
  }

  async cycleOpened(game: RpsGameRow, cycleNo: number, closesAt: Date): Promise<void> {
    await this.publish('rps.cycle_opened', game, {
      eventId: game.eventId,
      cycleNo,
      closesAt: closesAt.toISOString(),
    });
  }

  /** `RPS-5`: who won, who pays, and which event it settles. */
  async result(
    game: RpsGameRow,
    outcome: { readonly winnerId: string; readonly loserId: string; readonly byForfeit: boolean },
  ): Promise<void> {
    await this.publish('rps.result', game, {
      eventId: game.eventId,
      winnerId: outcome.winnerId,
      loserId: outcome.loserId,
      byForfeit: outcome.byForfeit,
    });
  }

  /** Notified rather than published — see the header. */
  async fellBack(game: RpsGameRow, reason: RpsFallbackReason): Promise<void> {
    this.logger.warn(`game ${game.id} fell back (${reason}); event ${game.eventId} confirms 50-50`);

    try {
      const facts = await this.events.invitationFacts(game.eventId);
      await this.notifications.trigger({
        templateKey: 'new.rps_fallback',
        recipients: [{ userId: game.challengerId }, { userId: game.challengeeId }],
        variables: { eventId: game.eventId, eventTitle: facts?.title ?? 'your event' },
        idempotencyKey: `rps-fallback:${game.id}`,
      });
    } catch (error) {
      // The same posture as a failed publish: the fallback is already decided
      // in PostgreSQL and the event still confirms. What is lost is the telling.
      this.logger.error(
        `could not notify the fallback for game ${game.id}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async publish(
    name: 'game.created' | 'rps.cycle_opened' | 'rps.result',
    game: RpsGameRow,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.bus.publish({
        name,
        actor: { type: 'system' },
        subject: { type: 'game', id: game.id },
        payload: { gameId: game.id, ...payload },
      });
    } catch (error) {
      this.logger.error(
        `could not publish ${name} for game ${game.id}: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
