/**
 * `EVENT_GAME_CANCEL`, answered from `EventService` (TASK-211 · `RPS-5`). See
 * the port for why the loser's cancel has no edit check.
 */

import { Injectable } from '@nestjs/common';

import { EventRejectedError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import type { EventGameCancelPort, GameCancelOutcome } from './event-game-cancel.port.js';

@Injectable()
export class EventGameCancelProvider implements EventGameCancelPort {
  constructor(private readonly events: EventService) {}

  async cancelAsGameLoser(
    eventId: string,
    userId: string,
    reason: string,
  ): Promise<GameCancelOutcome> {
    try {
      await this.events.cancelAsGameLoser(userId, eventId, reason);
      return 'cancelled';
    } catch (error) {
      if (!(error instanceof EventRejectedError)) throw error;
      return error.reason === 'not_found' ? 'not_found' : 'not_cancellable';
    }
  }
}
