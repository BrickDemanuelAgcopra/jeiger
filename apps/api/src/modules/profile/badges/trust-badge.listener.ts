/* oxlint-disable no-await-in-loop -- badges are revoked one at a time: a
   handful of them, each its own transaction and its own audit row. Firing them
   in parallel would interleave the audit trail for no gain. */
/**
 * `trust.action` → revoked badges (`TS-2`, `PROF-5`).
 *
 * Feature map §31 row 3's last enforcement action is "revoke badges", and the
 * badges are `user_badges`, which belongs to `modules/profile`. So the decision
 * travels as a domain event, exactly as the suspend/ban pair does into
 * `modules/identity` — see `TrustEnforcementListener` for the argument.
 *
 * ## It revokes *every* active badge, and that is the honest reading
 *
 * `trust.action` carries an account and a reason and does not name a badge. It
 * could — but a moderator deciding "this account should not be Elite while it
 * is under investigation" is not making a per-badge decision, and a payload
 * field the console had to fill in correctly would be a field somebody leaves
 * empty. `revoke_badges` means the recognitions come off; granting them back is
 * `permission.badge.manage`'s own console, where a person looks at each one.
 *
 * ## The permission is Community Manager's, not Trust & Safety's
 *
 * `ENFORCEMENT_PERMISSION.revoke_badges` is `permission.badge.manage`, which
 * §38 gives to Community Manager and not to Trust & Safety — "a moderator who
 * can remove a photo should not thereby be able to hand out Elite", and the
 * same argument runs backwards. So in practice this listener fires for a
 * Community Manager working a case, and a Trust & Safety operator who wants a
 * badge removed asks. That hand-off is recorded in PRD §12 rather than worked
 * around here.
 *
 * ## Idempotent
 *
 * `BadgeService.revoke` throws `BadgeNotHeldError` for a badge that is already
 * revoked, which is what a redelivery produces. That is swallowed; nothing else
 * is, and nothing is rethrown — a throw would leave the message unacknowledged
 * and redelivered for ever behind a failure that will not change.
 */

import { Injectable, Logger } from '@nestjs/common';
import { BADGE_KEYS, type DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { BadgeNotHeldError, BadgeService } from './badge.service.js';

interface TrustActionPayload {
  readonly action?: unknown;
  readonly targetType?: unknown;
  readonly targetId?: unknown;
  readonly actorId?: unknown;
  readonly reason?: unknown;
}

@Injectable()
export class TrustBadgeListener {
  private readonly logger = new Logger(TrustBadgeListener.name);

  constructor(private readonly badges: BadgeService) {}

  @OnDomainEvent('trust.action')
  async handle(envelope: DomainEventEnvelope): Promise<void> {
    const payload = (envelope.payload ?? {}) as TrustActionPayload;
    if (payload.action !== 'revoke_badges') return;

    if (payload.targetType !== 'user' || typeof payload.targetId !== 'string') {
      this.logger.error(
        `trust.action revoke_badges named a ${String(payload.targetType)} rather than a user; not applied`,
      );
      return;
    }
    if (typeof payload.actorId !== 'string') {
      // `BadgeService.revoke` writes an `admin_audit` row naming who decided; a
      // revocation attributed to nobody is one nobody is answerable for.
      this.logger.error('trust.action revoke_badges carried no actor; not applied');
      return;
    }

    const userId = payload.targetId;
    const actorId = payload.actorId;
    const reason = typeof payload.reason === 'string' ? payload.reason : 'Trust & Safety decision';

    for (const badgeKey of BADGE_KEYS) {
      try {
        await this.badges.revoke(userId, badgeKey, reason, actorId);
        this.logger.log(`revoked ${badgeKey} from ${userId} on a Trust & Safety decision`);
      } catch (error) {
        // Not held, or already revoked. The common case by far — an account
        // holds one or two of the catalogued badges.
        if (error instanceof BadgeNotHeldError) continue;
        this.logger.error(`could not revoke ${badgeKey} from ${userId}: ${messageOf(error)}`);
      }
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
