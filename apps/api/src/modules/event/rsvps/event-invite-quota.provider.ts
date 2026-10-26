/**
 * `EVENT_INVITE_QUOTA` over `InviteThrottle` (TASK-174, PRD §12 q1278).
 *
 * `InviteThrottle` counts one person per call and spends a count even when the
 * add is refused afterwards (its header says why). A batch of N is N counts;
 * the batch is refused when the last of them does not fit, and the counts
 * already spent stay spent — the same direction of error, toward refusal.
 */

import { Injectable } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { InviteThrottle } from '../participants/invite-throttle.js';
import type { EventInviteQuotaPort } from './event-rsvps.port.js';

@Injectable()
export class EventInviteQuota implements EventInviteQuotaPort {
  constructor(
    private readonly throttle: InviteThrottle,
    private readonly config: ConfigStore,
  ) {}

  async consume(
    userId: string,
    people: number,
  ): Promise<{
    readonly allowed: boolean;
    readonly retryAfterSeconds: number;
    readonly limit: number;
  }> {
    const limit = await this.config.get('event.participant_invites_per_day', {});
    let last = { allowed: true, retryAfterSeconds: 0 };
    for (let person = 0; person < people; person += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each count is one INCR; the order is the point
      last = await this.throttle.consume(userId, limit);
      if (!last.allowed) break;
    }
    return { ...last, limit };
  }
}
