/**
 * `trust.action` → a suspended or closed group (`TS-2`, `GRP-1`).
 *
 * `DELEGATED_ACTIONS` has listed `suspend_group` and `close_group` since P25
 * with the note that they have **no consumer until P42** — and that listing is
 * not decoration: an action in that set with no consumer in the running process
 * is one that is "recorded and never carried out", which is materially
 * different from one that fails. A moderator pressed a button, an `admin_audit`
 * row said so, and the group stayed live. This is the consumer.
 *
 * `modules/trust` may not write `groups` (CLAUDE.md's module rule), so the
 * decision travels as a domain event exactly as the suspend/ban pair does into
 * `modules/identity` and `revoke_badges` does into `modules/profile` — see
 * `TrustEnforcementListener` and `TrustBadgeListener` for the same argument in
 * the same words.
 *
 * ## The two actions land on two states, and that is the point of having both
 *
 * `suspend_group` → `suspended`, `close_group` → `closed`. §10 pairs "close"
 * with "restore", and an organizer may restore what they closed — so a Trust &
 * Safety decision must not use that state, or the group would be back in an
 * hour. `GROUP_STATUS_TRANSITIONS` lets only `suspended → approved`, which
 * `permission.community.manage` reaches and an organizer does not.
 *
 * That makes `close_group` the *lighter* of the two: "this community is over"
 * rather than "this community is under investigation". Both are
 * `permission.community.manage` in `ENFORCEMENT_PERMISSION`, so the console
 * offers a moderator both and the choice is theirs.
 *
 * ## Idempotent, and it never rethrows
 *
 * A redelivery finds the group already in the target state, which
 * `canTransitionGroup` refuses — swallowed, because that is success arriving
 * twice. Nothing else is rethrown either: a throw would leave the message
 * unacknowledged and redelivered forever behind a failure that will not change.
 * Every other outcome is logged at error level, because a recorded enforcement
 * that did not take effect needs somebody to look.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, GroupStatus } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { GroupRejectedError, GroupService } from '../listing/group.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

/** The two `DELEGATED_ACTIONS` entries this module answers for. */
const STATUS_FOR_ACTION: Record<string, GroupStatus> = {
  suspend_group: 'suspended',
  close_group: 'closed',
};

@Injectable()
export class GroupEnforcementListener {
  private readonly logger = new Logger(GroupEnforcementListener.name);

  constructor(private readonly groups: GroupService) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (typeof payload.action !== 'string') return;

    const status = STATUS_FOR_ACTION[payload.action];
    if (status === undefined) return;

    if (payload.targetType !== 'group' || typeof payload.targetId !== 'string') {
      this.logger.error(
        `trust.action ${payload.action} named a ${String(payload.targetType)} rather than a group; not applied`,
      );
      return;
    }
    if (typeof payload.actorId !== 'string') {
      // `setStatus` writes an `admin_audit` row naming who decided; an
      // enforcement attributed to nobody is one nobody is answerable for.
      this.logger.error(`trust.action ${payload.action} carried no actor; not applied`);
      return;
    }

    const note = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';

    try {
      await this.groups.setStatus(payload.targetId, status, payload.actorId, {
        note,
        byAdmin: true,
      });
      this.logger.log(`group ${payload.targetId} ${status} on a Trust & Safety decision`);
    } catch (error) {
      if (error instanceof GroupRejectedError && error.reason === 'illegal_transition') {
        // Already there, or already gone. The common case for a redelivery.
        this.logger.debug?.(
          `trust.action ${payload.action} on ${payload.targetId} was already applied`,
        );
        return;
      }
      this.logger.error(
        `could not apply ${payload.action} to group ${payload.targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
