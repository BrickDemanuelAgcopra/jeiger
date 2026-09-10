/**
 * `trust.action` → an account's status (`TS-2`, `AUTH-7`).
 *
 * `modules/trust` decides that an account should be suspended or banned and may
 * not write `users.status` — CLAUDE.md's module rule, and `identity`'s own
 * README is stricter still: nothing outside that folder injects anything from
 * it. So the decision travels as a domain event and this class is what carries
 * it out.
 *
 * ## Why this is not a service call
 *
 * The alternative is `identity` exporting an enforcement method, which would be
 * the second export from a module whose whole design is that it has one. It
 * would also make `trust` unable to record a decision while `identity` was
 * unwell, and a moderation decision that cannot be *recorded* because a
 * downstream module is down is worse than one that is recorded and carried out
 * a second later.
 *
 * The cost is stated where it is paid: a `trust.action` that never reaches the
 * bus leaves `cases.actions_json[].delivered` false, so the console shows
 * "ban — not delivered" rather than a moderator believing an account is banned.
 *
 * ## Idempotent, because Redis Streams are at-least-once (ADR-003)
 *
 * `AdminUsersService.changeStatus` refuses a transition to a state the account
 * is already in with `UserStatusRejectedError('already')`, which is exactly
 * what a redelivery produces. That is swallowed; every other refusal is logged
 * at `error`, because a suspension that could not be applied is something an
 * operator has to see.
 *
 * ## The actor is the moderator, not the system
 *
 * `payload.actorId` is carried through, so the `admin_audit` row this produces
 * names the person who decided rather than a process. A suspension attributed
 * to "system" would be a suspension nobody is answerable for.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope, EnforcementAction, UserStatusAction } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { AdminUsersService, UserStatusRejectedError } from './admin-users.service.js';

/** The two enforcement actions this module answers for, and what each means here. */
const STATUS_FOR_ACTION: Partial<Record<EnforcementAction, UserStatusAction>> = {
  suspend_user: 'suspend',
  ban_user: 'ban',
};

/** The slice of `trust.action`'s payload this listener reads. */
interface TrustActionPayload {
  readonly caseId?: unknown;
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class TrustEnforcementListener {
  private readonly logger = new Logger(TrustEnforcementListener.name);

  constructor(private readonly users: AdminUsersService) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;

    const action = payload.action;
    if (typeof action !== 'string') return;

    const status = STATUS_FOR_ACTION[action as EnforcementAction];
    // Every other action belongs to another module. Returning rather than
    // logging: one event name carries thirteen actions, so "not mine" is the
    // common case and a log line per event would be noise.
    if (status === undefined) return;

    if (payload.targetType !== 'user' || typeof payload.targetId !== 'string') {
      this.logger.error(
        `trust.action ${action} named a ${String(payload.targetType)} rather than a user; not applied`,
      );
      return;
    }

    const actorId = typeof payload.actorId === 'string' ? payload.actorId : null;
    if (actorId === null) {
      /*
       * `changeStatus` requires an actor: its `admin_audit` row names who
       * decided, and `self` refuses an operator acting on their own account.
       * An automated enforcement path — which does not exist yet — will need an
       * explicit system actor rather than a null, so refusing now is the honest
       * failure.
       */
      this.logger.error(`trust.action ${action} carried no actor; not applied`);
      return;
    }

    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';

    try {
      await this.users.changeStatus({
        actorId,
        userId: payload.targetId,
        action: status,
        reason,
      });
      this.logger.log(
        `applied ${action} to ${payload.targetId} from case ${String(payload.caseId)}`,
      );
    } catch (error) {
      if (error instanceof UserStatusRejectedError && error.reason === 'already') {
        // A redelivery, or a moderator who suspended an account twice. Both
        // are the state the decision asked for.
        return;
      }
      /*
       * Logged and **not rethrown**. A throw leaves the message unacknowledged
       * and it is redelivered for ever: an account that is `deleted`, or an
       * operator who suspended their own account, will fail identically on
       * every retry and would block the consumer group behind it. The case
       * still records the decision, and this log line is what an operator acts
       * on.
       */
      this.logger.error(`could not apply ${action} to ${payload.targetId}: ${messageOf(error)}`);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
