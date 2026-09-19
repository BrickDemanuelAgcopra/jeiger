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
 *
 * P75: every announcement here already runs once, after its row committed, so
 * this is also where the **dating funnel** is counted (`DatingFunnelRecorder`,
 * `datingFunnelStepsOfSwipe`, `datingFunnelStepOfMatchChange`) — one place,
 * rather than a second call beside every publish, which the next caller could
 * forget. The step is counted whether or not the publish
 * succeeded: the funnel is about what happened, not about the bus.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  datingFunnelStepOfMatchChange,
  datingFunnelStepsOfSwipe,
  type DatingMatchChange,
  type SwipeLogKind,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { DatingFunnelRecorder } from '../analytics/dating-funnel.recorder.js';

/** What `match.updated` says happened (P67). */
export type MatchChange = DatingMatchChange;

export interface SwipedEvent {
  readonly actorId: string;
  readonly targetId: string;
  readonly action: SwipeLogKind;
  readonly mutual: boolean;
  /**
   * P68: what the like carried. A SuperSwipe or a Note is published with
   * `action: 'like'` — the relation it wrote — so P67's listener matches on it
   * unchanged, and the signal rides beside it for anybody who cares.
   */
  readonly signal?: 'superswipe' | 'note';
}

@Injectable()
export class DatingEvents {
  private readonly logger = new Logger(DatingEvents.name);

  constructor(
    private readonly events: EventBusPublisher,
    private readonly funnel: DatingFunnelRecorder,
  ) {}

  async swiped(event: SwipedEvent): Promise<void> {
    await this.funnel.recordAll(datingFunnelStepsOfSwipe(event));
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

  /** P67. A match exists: the pair and the window, nothing about who moves first. */
  async matchCreated(event: {
    readonly matchId: string;
    readonly userIds: readonly [string, string];
    readonly expiresAt: Date;
  }): Promise<void> {
    await this.funnel.record('matched', { entityType: 'match', entityId: event.matchId });
    try {
      await this.events.publish({
        name: 'match.created',
        actor: { type: 'system' },
        subject: { type: 'match', id: event.matchId },
        payload: {
          matchId: event.matchId,
          userIds: [...event.userIds],
          expiresAt: event.expiresAt.toISOString(),
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish match.created for ${event.matchId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** P67. Everything after creation, `change` saying which (the `event.updated` shape). */
  async matchUpdated(event: {
    readonly matchId: string;
    readonly userIds: readonly [string, string];
    readonly change: MatchChange;
    readonly expiresAt: Date;
    /** The person whose act it was, or the platform (a timer, a toggle). */
    readonly actorId: string | null;
  }): Promise<void> {
    const step = datingFunnelStepOfMatchChange(event.change);
    if (step !== null) {
      await this.funnel.record(step, { entityType: 'match', entityId: event.matchId });
    }
    try {
      await this.events.publish({
        name: 'match.updated',
        actor: event.actorId === null ? { type: 'system' } : { type: 'user', id: event.actorId },
        subject: { type: 'match', id: event.matchId },
        payload: {
          matchId: event.matchId,
          userIds: [...event.userIds],
          change: event.change,
          expiresAt: event.expiresAt.toISOString(),
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish match.updated (${event.change}) for ${event.matchId}: ` +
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
  /**
   * P71 · `DATE-7`. Snooze or Incognito changed; the search CDC consumer
   * reindexes the person. `change` only — never the status or the length.
   */
  async visibilityChanged(
    userId: string,
    change: 'snoozed' | 'unsnoozed' | 'incognito_on' | 'incognito_off',
  ): Promise<void> {
    try {
      await this.events.publish({
        name: 'dating.visibility_changed',
        actor: { type: 'user', id: userId },
        subject: { type: 'user', id: userId },
        payload: { userId, change },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish dating.visibility_changed (${change}) for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
