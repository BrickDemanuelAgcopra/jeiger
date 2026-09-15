/**
 * Who is offered the review form on an event (`EVT-9`; feature map §16, §37
 * `event_reviews`; P50 · TASK-050 — acceptance: **flag off hides the review
 * composer**).
 *
 * One decision, read twice: `GET /events/:id` shows or hides the composer with
 * it, and `EventSubjectContributor.mayReview` refuses `POST /reviews/event/:id`
 * with it, so the page cannot offer a form the write then refuses — or, worse,
 * hide a form the write would accept.
 *
 * In order, the first that applies wins:
 *
 * | reason | when |
 * |---|---|
 * | `signed_out` | no viewer |
 * | `disabled` | `event_reviews` is off for this viewer, in this event's country |
 * | `not_published` | a draft (a cancelled or archived event that happened stays reviewable) |
 * | `owner` | the viewer can change the event, and `review.self_review_allowed` is false |
 * | `not_started` | the event has no start, or it is in the future (q286) |
 * | `not_attended` | `event.review_requires_attendance` and the viewer did not attend |
 *
 * **The flag fails closed**: `FlagsService` resolves every failure off, which
 * hides the composer rather than showing one on an outage.
 */

import { Injectable } from '@nestjs/common';
import type { ReviewComposer } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventAttendees } from '../attendees/event-attendees.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';

@Injectable()
export class EventReviewEligibility {
  constructor(
    private readonly flags: FlagsService,
    private readonly config: ConfigStore,
    private readonly contexts: EventConfigContext,
    private readonly access: EventAccess,
    private readonly attendees: EventAttendees,
  ) {}

  async composerFor(
    principal: Pick<Principal, 'id' | 'userType'> | null,
    event: EventRow,
    now: Date = new Date(),
  ): Promise<ReviewComposer> {
    if (principal === null) return hidden('signed_out');

    const context = await this.contexts.forLocation(event.locationId);
    const on = await this.flags.isOn('event_reviews', {
      userId: principal.id,
      userType: principal.userType,
      ...(context.region === undefined ? {} : { country: context.region }),
    });
    if (!on) return hidden('disabled');

    if (event.status === 'draft') return hidden('not_published');

    if (
      !(await this.config.get('review.self_review_allowed')) &&
      (await this.access.canEdit(principal.id, event))
    ) {
      return hidden('owner');
    }

    if (event.startsAt === null || event.startsAt.getTime() > now.getTime()) {
      return hidden('not_started');
    }

    if (
      (await this.config.get('event.review_requires_attendance', context)) &&
      !(await this.attendees.isAttending(principal.id, event))
    ) {
      return hidden('not_attended');
    }

    return { shown: true, reason: null };
  }
}

function hidden(reason: NonNullable<ReviewComposer['reason']>): ReviewComposer {
  return { shown: false, reason };
}
