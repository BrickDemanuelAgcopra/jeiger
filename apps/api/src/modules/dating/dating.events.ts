/**
 * The events this module publishes.
 *
 * `dating.preferences_updated` (P65): subject `user`, payload `{ userId }` and
 * nothing else — a filter is a preference, and the stream is read by every
 * consumer group. The search CDC consumer reindexes the account, because the
 * person's own age band and seeking answer are on their candidate document.
 *
 * `dating.swiped` (P66): a like, a pass or a backtrack, after its row
 * committed, with `mutual` as the write saw it under the pair lock. P67
 * subscribes to create the match and re-verifies through `DATING_LIKES`,
 * because an envelope can arrive late.
 *
 * A failed publish is logged and never thrown — the row is committed, the
 * consumer is behind until the next write, the `ProfileEvents` trade.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { SwipeLogKind } from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

export interface SwipedEvent {
  readonly actorId: string;
  readonly targetId: string;
  readonly action: SwipeLogKind;
  readonly mutual: boolean;
}

@Injectable()
export class DatingEvents {
  private readonly logger = new Logger(DatingEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async swiped(event: SwipedEvent): Promise<void> {
    try {
      await this.events.publish({
        name: 'dating.swiped',
        actor: { type: 'user', id: event.actorId },
        subject: { type: 'user', id: event.targetId },
        payload: { ...event },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish dating.swiped for ${event.actorId} → ${event.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  async preferencesUpdated(userId: string): Promise<void> {
    try {
      await this.events.publish({
        name: 'dating.preferences_updated',
        actor: { type: 'user', id: userId },
        subject: { type: 'user', id: userId },
        payload: { userId },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish dating.preferences_updated for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
