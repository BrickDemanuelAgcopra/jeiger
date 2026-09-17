/**
 * `dating.preferences_updated` — the one event this task publishes.
 *
 * Subject `user`, payload `{ userId }` and nothing else: a filter is a
 * preference, and the stream is read by every consumer group. The search CDC
 * consumer reindexes the account, because the person's own age band and
 * seeking answer are on their candidate document. A failed publish is logged
 * and never thrown — the row is committed, the document is stale until the
 * next write or reindex, the `ProfileEvents` trade.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

@Injectable()
export class DatingEvents {
  private readonly logger = new Logger(DatingEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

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
