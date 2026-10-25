/**
 * What a co-host change tells anybody (TASK-171 · `EVT-14`; PDD §8.13).
 *
 * `GiftAnnouncer`'s posture: **after commit and best-effort**. The row and its
 * audit are already written; a queue that blinked must not turn a successful
 * invitation into a failed request, so a failure here is logged and
 * swallowed. Each trigger is keyed on the row and the moment, so a retried
 * call enqueues once.
 *
 * - `events.cohost_invited` → the person asked (an in-app invitation, so an
 *   account only: push, inbox and their email).
 * - `events.cohost_answered` → the creator, on an accept or a decline.
 * - `events.cancelled_by_cohost` → the creator, when a co-host cancelled
 *   (PRD EVT-14: "a cancel notifies the creator"). `EventService.cancel`
 *   calls it; a creator cancelling their own event hears nothing new.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { CohostAnswer } from '@jeiger/contracts';

import { NotificationsService } from '../../notification/notifications.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { EventRow } from '../entities/event.entity.js';

/** The name a person is announced under when their profile has none. */
const SOMEONE = 'Someone';

@Injectable()
export class CohostAnnouncer {
  private readonly logger = new Logger(CohostAnnouncer.name);

  constructor(
    private readonly notifications: NotificationsService,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
  ) {}

  async invited(event: EventRow, inviteeId: string, invitedById: string, at: Date): Promise<void> {
    await this.safely(`events.cohost_invited for ${event.id}/${inviteeId}`, async () => {
      await this.notifications.trigger({
        templateKey: 'events.cohost_invited',
        recipients: [{ userId: inviteeId }],
        variables: {
          eventTitle: event.title ?? '',
          invitedByName: await this.nameOf(invitedById),
          eventId: event.id,
        },
        idempotencyKey: `event:${event.id}:cohost:${inviteeId}:invited:${at.getTime()}`,
      });
    });
  }

  async answered(event: EventRow, cohostId: string, answer: CohostAnswer, at: Date): Promise<void> {
    if (event.organizerUserId === null) return;
    const creatorId = event.organizerUserId;
    await this.safely(`events.cohost_answered for ${event.id}/${cohostId}`, async () => {
      await this.notifications.trigger({
        templateKey: 'events.cohost_answered',
        recipients: [{ userId: creatorId }],
        variables: {
          eventTitle: event.title ?? '',
          cohostName: await this.nameOf(cohostId),
          answer: answer === 'accept' ? 'accepted' : 'declined',
          eventId: event.id,
        },
        idempotencyKey: `event:${event.id}:cohost:${cohostId}:answered:${at.getTime()}`,
      });
    });
  }

  /** A co-host cancelled `event`; its creator is told. Nothing when the creator did it. */
  async cancelledByCohost(
    event: EventRow,
    cancelledById: string,
    reason: string | null,
  ): Promise<void> {
    if (event.organizerUserId === null || event.organizerUserId === cancelledById) return;
    const creatorId = event.organizerUserId;
    await this.safely(`events.cancelled_by_cohost for ${event.id}`, async () => {
      await this.notifications.trigger({
        templateKey: 'events.cancelled_by_cohost',
        recipients: [{ userId: creatorId }],
        variables: {
          eventTitle: event.title ?? '',
          cohostName: await this.nameOf(cancelledById),
          reason: reason ?? '',
          eventId: event.id,
        },
        idempotencyKey: `event:${event.id}:cancelled_by_cohost`,
      });
    });
  }

  private async nameOf(userId: string): Promise<string> {
    const named = await this.names.displayNamesOf([userId]);
    const name = named.get(userId)?.trim();
    return name === undefined || name.length === 0 ? SOMEONE : name;
  }

  private async safely(what: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.logger.warn(
        `could not announce ${what}: ` + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
