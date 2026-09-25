/**
 * What makes an official community event different from anybody's event
 * (P88c · `SOC-4`; feature map §19 "Community Managers, official community
 * events", §11 "community (official)"; ADR-114).
 *
 * An official event is `events.type = 'community'`. §19 gives the consumer
 * "Attend", the organizer "—" and the Super Admin "Staff permissions, events
 * CMS", so it is the **platform's** event, run by its community team, and four
 * rules follow from that. Each is here rather than in `EventService` because
 * the create, the edit, the publish and `EventAccess` all ask them.
 *
 * **1. The team runs it, not whoever pressed "create".** Any holder of
 * `permission.community.manage` may change an official event, and nobody else
 * — including its creator once they no longer hold the permission
 * (`EventAccess.canEdit`). `events.organizer_user_id` still names the staff
 * member who created it, because the column is NOT NULL and the audit trail
 * wants a person, but it confers nothing.
 *
 * **2. It is asked of the switch, never of a staff member's plan.** The
 * consumer routes gate `event.create.<kind>` and `events.per_month` with
 * `@Requires`, which resolves the *caller's* plan: a Community Manager's
 * personal subscription would decide whether the platform may hold an event,
 * and each official event would spend that person's monthly allowance. So an
 * official event is created and published only through the staff console
 * (`/admin/community/events`, `@RequiresPermission`), and the capabilities it
 * needs are asked at `can()`'s **flag step alone** — `FlagsService.allowsFeature`
 * — for the event's own country. The `community_events` flag stops new
 * official events (create and publish) and never an edit, a cancellation or an
 * archive, P82b's "turning a capability off stops new things".
 *
 * **3. It is free and has no venue booking.** A paid event's ticket money is
 * paid out to `organizer_user_id` (P86b's `PAYOUT_ACCOUNTS`), and a venue
 * booking's deposit is charged to it (P77a) — so a paid or venue-booked
 * official event would move the platform's money through one employee's
 * personal account. Nothing names a payee for the platform, so both are
 * refused until something does (PRD §12 q701).
 *
 * **4. It is standalone.** A group event is the group's organizers' to run
 * (`permission.event.edit` at the group), and an official event run by the
 * community team inside somebody else's group would have two sets of editors
 * with no rule between them. §38's "official groups" are not built (q702).
 */

import { Injectable } from '@nestjs/common';
import {
  OFFICIAL_EVENT_TYPE,
  attributeFeatureKeysFor,
  featureKeyForEventType,
  type EventFormat,
  type FlagContext,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventRejectedError } from '../event-errors.js';

/** The kind an official event is — `@jeiger/contracts`' since P88f, which the surfaces label from. */
export { OFFICIAL_EVENT_TYPE };

/** The permission that runs official events (§38 "Community Manager"). */
export const COMMUNITY_MANAGE_PERMISSION = 'permission.community.manage';

/** What an official event may not carry (rules 3 and 4). */
export interface OfficialEventShape {
  readonly groupId?: string | null | undefined;
  readonly venueBusinessId?: string | null | undefined;
  readonly isPaid?: boolean | undefined;
  readonly draftId?: string | undefined;
}

@Injectable()
export class OfficialEventRules {
  constructor(
    private readonly flags: FlagsService,
    private readonly rbac: RbacService,
  ) {}

  /** Rule 1: may this account run official events? Asked at the global scope. */
  async isStaff(userId: string): Promise<boolean> {
    return this.rbac.can(userId, COMMUNITY_MANAGE_PERMISSION);
  }

  /** Refuse unless this account is on the community team. */
  async assertStaff(userId: string): Promise<void> {
    if (!(await this.isStaff(userId))) {
      throw new EventRejectedError(
        'not_permitted',
        'Official community events are run by the community team.',
        { permission: COMMUNITY_MANAGE_PERMISSION },
      );
    }
  }

  /** Rules 3 and 4, for a create or an edit. A field left `undefined` is not being written. */
  assertShape(shape: OfficialEventShape): void {
    if (shape.draftId !== undefined) {
      throw new EventRejectedError('invalid', 'An official event is not made from a draft.');
    }
    if (shape.groupId != null) {
      throw new EventRejectedError('invalid', 'An official event does not belong to a group.');
    }
    if (shape.venueBusinessId != null) {
      throw new EventRejectedError(
        'invalid',
        'An official event cannot book a venue: nothing names who would pay the deposit.',
      );
    }
    if (shape.isPaid === true) {
      throw new EventRejectedError(
        'invalid',
        'An official event is free: nothing names who would be paid for its tickets.',
      );
    }
  }

  /** Rule 2: the `community_events` switch, for the event's country. Asked at create and publish. */
  async assertOpen(context: FlagContext): Promise<void> {
    await this.assertFlags(featureKeyForEventType(OFFICIAL_EVENT_TYPE), context);
  }

  /** Rule 2: an online or hybrid official event asks the format's switch, not a plan. */
  async assertAttributes(
    context: FlagContext,
    attributes: { readonly format: EventFormat; readonly isPaid: boolean },
  ): Promise<void> {
    for (const featureKey of attributeFeatureKeysFor(attributes)) {
      // Sequential on purpose: the first refusal is the one reported.
      // oxlint-disable-next-line no-await-in-loop
      await this.assertFlags(featureKey, context);
    }
  }

  private async assertFlags(
    featureKey: Parameters<FlagsService['allowsFeature']>[0],
    context: FlagContext,
  ): Promise<void> {
    if (await this.flags.allowsFeature(featureKey, context)) return;
    // `RequiresGuard`'s shape, so a console renders one refusal whichever door refused.
    throw new EventRejectedError('capability', 'This capability is switched off here.', {
      featureKey,
      reason: 'flag',
    });
  }
}
