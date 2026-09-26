/**
 * TASK-092f · a group change reprices its organizer's per-group subscription
 * (feature map §39 "group count drives price").
 *
 * `group.updated` names the group and which part moved, never who runs it
 * (`GroupEvents`: no group content on the bus). Three kinds can change a count:
 * `group` (created — maybe straight to approved), `status` (approved, closed,
 * restored, suspended, deleted) and `organizers` (a transfer). The listener
 * asks the group module who runs the group **now** and recounts that account;
 * the one account no event can name — the organizer a transfer took the group
 * *from* — is the daily sweep's (q810).
 *
 * It **rethrows**: a lost recount is money charged for a group somebody closed,
 * or not charged for one they opened. A redelivered envelope recounts again,
 * which is harmless because a recount computes and never increments.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { ORGANIZER_GROUPS, type OrganizerGroupsPort } from '../../group/organizer-groups.port.js';
import { OrganizerSeatsService } from './organizer-seats.service.js';

/** The `group.updated` changes that can move a billable group count. */
export const COUNT_MOVING_GROUP_CHANGES: readonly string[] = ['group', 'status', 'organizers'];

@Injectable()
export class OrganizerSeatsListener {
  private readonly logger = new Logger(OrganizerSeatsListener.name);

  constructor(
    private readonly seats: OrganizerSeatsService,
    @Inject(ORGANIZER_GROUPS) private readonly groups: OrganizerGroupsPort,
  ) {}

  @OnDomainEvent('group.updated')
  async onGroupUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as { groupId?: unknown; change?: unknown };
    if (
      typeof payload.change !== 'string' ||
      !COUNT_MOVING_GROUP_CHANGES.includes(payload.change)
    ) {
      return;
    }
    const groupId =
      typeof payload.groupId === 'string'
        ? payload.groupId
        : envelope.subject?.type === 'group'
          ? envelope.subject.id
          : null;
    if (groupId === null) {
      this.logger.error(`${envelope.name} ${envelope.id} names no group; ignored`);
      return;
    }

    const organizer = await this.groups.primaryOrganizerOf(groupId);
    if (organizer === null) return;
    await this.seats.recount(organizer);
  }
}
