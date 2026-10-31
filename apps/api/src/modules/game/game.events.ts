/**
 * What the rest of the platform hears about a game, and what the two players
 * are told (PDD §9.1, §9.2, §12; P58, P60).
 *
 * ## Domain events
 *
 * Three names are in `DOMAIN_EVENT_NAMES`: `game.created`, `rps.cycle_opened`
 * and `rps.result`. Settlement (P77) consumes the third — `rps.result` →
 * `event.confirmed` → settlement. **A publish failure never fails the move**:
 * the authoritative state is already in PostgreSQL, and a Redis blip must not
 * roll back a decided match. What is lost is an announcement, and the row still
 * says what happened.
 *
 * ## Notifications (`RPS-4`, `RPS-5`, `NOT-2`; P60)
 *
 * | moment                        | template               | to                         |
 * | ----------------------------- | ---------------------- | -------------------------- |
 * | game created (accepted)       | `new.rps_accepted`     | both, one trigger          |
 * | cycle 2… opens                | `new.rps_cycle_opened` | each, with their own score |
 * | countdown reminder due        | `new.rps_countdown`    | the seat that has not picked |
 * | match decided                 | `new.rps_result`       | each, won or lost          |
 * | outage fallback               | `new.rps_fallback`     | both, one trigger          |
 *
 * **Cycle 1 has no `cycle_opened` message.** Accepting a challenge opens the
 * first window in the same transaction (PRD §12 q341), so `new.rps_accepted` —
 * "your match has started, pick within N minutes" — *is* that message, and two
 * sends in the same second to the same person would say one thing twice
 * (q342). The domain event is still published for every cycle.
 *
 * **A message that differs per player is a trigger per player.** The engine
 * renders one set of variables per trigger, and "You 1, your opponent 0" is a
 * different sentence to each seat; each trigger's idempotency key names the
 * recipient, so a redelivered decision enqueues each message once.
 *
 * **A notification failure never fails the move either**, for the reason a
 * publish failure does not. The triggers run inside the caller's transaction,
 * as the last thing before it commits — `NotificationsService.trigger` only
 * enqueues — which is the arrangement P58's fallback already had.
 *
 * **The fallback has no domain event.** PDD §9.2 asks for a notification, not
 * for an event, and `DOMAIN_EVENT_NAMES` is a closed catalogue (PRD §12 q335).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RpsFallbackReason, RpsScore, RpsSeat } from '@jeiger/contracts';

import {
  EVENT_NEGOTIATION,
  type EventNegotiationPort,
} from '../event/negotiation/event-negotiation.port.js';
import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { NotificationsService } from '../notification/notifications.service.js';
import type { RpsGameRow } from './entities/rps-game.entity.js';

/** When a title cannot be read — the message still goes, and still makes sense. */
const UNTITLED = 'your event';

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** "You 1, your opponent 0" — seat-relative, so both players read it the right way round. */
export function scoreTextFor(seat: RpsSeat, score: RpsScore): string {
  const mine = seat === 'challenger' ? score.challenger : score.challengee;
  const theirs = seat === 'challenger' ? score.challengee : score.challenger;
  return `You ${String(mine)}, your opponent ${String(theirs)}`;
}

/**
 * The sentence `new.rps_result` carries for one player. TASK-211 (PRD §12
 * q1335 D1): the result is a suggestion, so the loser is asked and nothing is
 * charged until they confirm.
 */
export function outcomeTextFor(won: boolean, byForfeit: boolean): string {
  if (won) {
    return byForfeit
      ? 'You won the match on a forfeit. Your opponent decides whether they will pay for the date.'
      : 'You won the match. Your opponent decides whether they will pay for the date.';
  }
  return byForfeit
    ? 'You lost the match on a forfeit. Will you pay for the date? Nothing is charged until you confirm.'
    : 'You lost the match. Will you pay for the date? Nothing is charged until you confirm.';
}

@Injectable()
export class GameEvents {
  private readonly logger = new Logger(GameEvents.name);

  constructor(
    private readonly bus: EventBusPublisher,
    private readonly notifications: NotificationsService,
    @Inject(EVENT_NEGOTIATION) private readonly events: EventNegotiationPort,
  ) {}

  /** PDD §9.1: "invitee Accept … ─▶ game.created ─▶ notify both (Play deep link)". */
  async created(game: RpsGameRow): Promise<void> {
    await this.publish('game.created', game, {
      eventId: game.eventId,
      challengerId: game.challengerId,
      challengeeId: game.challengeeId,
      bestOf: game.bestOf,
    });

    await this.notify(game, 'new.rps_accepted', async (eventTitle) => [
      {
        templateKey: 'new.rps_accepted',
        recipients: [{ userId: game.challengerId }, { userId: game.challengeeId }],
        variables: {
          gameId: game.id,
          eventId: game.eventId,
          eventTitle,
          bestOf: game.bestOf,
          minutesLeft: game.cycleMinutes,
        },
        idempotencyKey: `rps-accepted:${game.id}`,
      },
    ]);
  }

  /**
   * A window opened. Published always; notified unless the caller says the
   * opening was already announced (cycle 1, opened by accepting — q342).
   */
  async cycleOpened(
    game: RpsGameRow,
    cycleNo: number,
    closesAt: Date,
    options: { readonly notify: boolean; readonly now: Date },
  ): Promise<void> {
    await this.publish('rps.cycle_opened', game, {
      eventId: game.eventId,
      cycleNo,
      closesAt: closesAt.toISOString(),
    });
    if (!options.notify) return;

    const minutesLeft = Math.max(
      1,
      Math.round((closesAt.getTime() - options.now.getTime()) / 60_000),
    );
    const score = game.score as RpsScore;
    await this.notify(game, 'new.rps_cycle_opened', async (eventTitle) =>
      (['challenger', 'challengee'] as const).map((seat) => {
        const userId = seat === 'challenger' ? game.challengerId : game.challengeeId;
        return {
          templateKey: 'new.rps_cycle_opened',
          recipients: [{ userId }],
          variables: {
            gameId: game.id,
            eventId: game.eventId,
            eventTitle,
            cycleNo,
            minutesLeft,
            scoreText: scoreTextFor(seat, score),
          },
          idempotencyKey: `rps-cycle-opened:${game.id}:${String(cycleNo)}:${userId}`,
        };
      }),
    );
  }

  /** `RPS-4`: one seat has not picked and the window is closing. */
  async countdown(
    game: RpsGameRow,
    reminder: {
      readonly seat: RpsSeat;
      readonly cycleNo: number;
      readonly minutesLeft: number;
      readonly idempotencyKey: string;
    },
  ): Promise<void> {
    const userId = reminder.seat === 'challenger' ? game.challengerId : game.challengeeId;
    await this.notify(game, 'new.rps_countdown', async (eventTitle) => [
      {
        templateKey: 'new.rps_countdown',
        recipients: [{ userId }],
        variables: {
          gameId: game.id,
          eventTitle,
          cycleNo: reminder.cycleNo,
          minutesLeft: reminder.minutesLeft,
        },
        idempotencyKey: reminder.idempotencyKey,
      },
    ]);
  }

  /** `RPS-5`: who won, who pays, and which event it settles — "both notified". */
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

    await this.notify(game, 'new.rps_result', async (eventTitle) =>
      [outcome.winnerId, outcome.loserId].map((userId) => ({
        templateKey: 'new.rps_result',
        recipients: [{ userId }],
        variables: {
          gameId: game.id,
          eventId: game.eventId,
          eventTitle,
          outcomeText: outcomeTextFor(userId === outcome.winnerId, outcome.byForfeit),
        },
        idempotencyKey: `rps-result:${game.id}:${userId}`,
      })),
    );
  }

  /** Notified rather than published — see the header. */
  async fellBack(game: RpsGameRow, reason: RpsFallbackReason): Promise<void> {
    this.logger.warn(`game ${game.id} fell back (${reason}); event ${game.eventId} confirms 50-50`);

    await this.notify(game, 'new.rps_fallback', async (eventTitle) => [
      {
        templateKey: 'new.rps_fallback',
        recipients: [{ userId: game.challengerId }, { userId: game.challengeeId }],
        variables: { eventId: game.eventId, eventTitle },
        idempotencyKey: `rps-fallback:${game.id}`,
      },
    ]);
  }

  /**
   * Resolve the title once, build the triggers, enqueue them — and never throw.
   *
   * The title falls back to a neutral phrase rather than dropping the message:
   * "your match for your event has started" is still worth sending, and a
   * player who never hears the window opened forfeits for it.
   */
  private async notify(
    game: RpsGameRow,
    label: string,
    build: (eventTitle: string) => Promise<Parameters<NotificationsService['trigger']>[0][]>,
  ): Promise<void> {
    try {
      let eventTitle = UNTITLED;
      try {
        eventTitle = (await this.events.invitationFacts(game.eventId))?.title ?? UNTITLED;
      } catch (error) {
        this.logger.warn(`could not read the title of ${game.eventId}: ${messageOf(error)}`);
      }

      for (const trigger of await build(eventTitle)) {
        try {
          // Sequential and at most two: one Redis round trip each. Each on its
          // own, so the winner's failed enqueue does not silence the loser's.
          // oxlint-disable-next-line no-await-in-loop
          await this.notifications.trigger(trigger);
        } catch (error) {
          this.logger.error(
            `could not notify ${label} (${trigger.idempotencyKey ?? 'no key'}) for game ${game.id}: ${messageOf(error)}`,
          );
        }
      }
    } catch (error) {
      this.logger.error(`could not notify ${label} for game ${game.id}: ${messageOf(error)}`);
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
      this.logger.error(`could not publish ${name} for game ${game.id}: ${messageOf(error)}`);
    }
  }
}
