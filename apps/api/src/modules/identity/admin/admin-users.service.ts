/**
 * The support console's account operations (`AUTH-7`, feature map §1 and §38).
 *
 * It lives in `modules/identity` because it reads and writes `users`, and
 * CLAUDE.md forbids a module touching another module's tables — the RBAC engine
 * that decides *who may call this* is `modules/config`'s, and the two meet at
 * `@RequiresPermission()` on the controller. Roles come back through
 * `RbacService`'s exported port, never through a join.
 *
 * **Search is by blind index and therefore exact.** An operator who already
 * knows an address or a number can find the account; nobody can browse. That is
 * the same asymmetry `users.email_index` exists to provide and the same choice
 * `AdminDataRequestsController` already made, and it is why the summary carries
 * `hasEmail`/`hasPhone` rather than the values.
 *
 * **Four verbs, and the pairs are not interchangeable.** `unban` reverses a ban
 * and `reinstate` lifts a suspension; both end at `active`, and keeping them
 * apart is what makes an appeal reconstructable from `admin_audit` a year
 * later. Applying one to the wrong state is refused rather than quietly
 * treated as the other.
 *
 * **Every change revokes the account's sessions and writes two logs.** A
 * suspension that left a live access token working for its remaining minutes
 * would be a suspension that did not take effect, and `admin_audit` (what this
 * operator did) and `user_audit_trail` (what happened to this account) answer
 * different questions to different people.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  type AdminUserSummary,
  type UserStatusAction,
  type UserStatusDenyReason,
  type UserStatus,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { ActivityTrailService } from '../activity/activity-trail.service.js';
import { User } from '../entities/user.entity.js';
import { SessionService } from '../session/session.service.js';
import { UserStore } from '../user-store.service.js';

/** The `admin_audit` verb and entity type for the enforcement console. */
export const USER_STATUS_AUDIT_ACTION = 'user.status';
export const USER_AUDIT_ENTITY_TYPE = 'user';

/** Raised for every refusal. The reason reaches the operator, who is trusted. */
export class UserStatusRejectedError extends Error {
  constructor(
    readonly reason: UserStatusDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'UserStatusRejectedError';
  }
}

/**
 * What each verb requires and what it produces.
 *
 * A table rather than a switch, because the interesting property is that every
 * verb states the states it applies *from* — so "reinstate a banned account"
 * cannot fall through to a default that quietly does something.
 */
const TRANSITIONS: Readonly<
  Record<
    UserStatusAction,
    {
      readonly from: readonly UserStatus[];
      readonly to: UserStatus;
      readonly revokesSessions: boolean;
      readonly activity:
        'account_suspended' | 'account_banned' | 'account_unbanned' | 'account_reinstated';
    }
  >
> = {
  suspend: {
    from: ['active'],
    to: 'suspended',
    revokesSessions: true,
    activity: 'account_suspended',
  },
  // A suspended account can be banned without being reinstated first: an
  // investigation that starts with a suspension and ends with a ban is the
  // ordinary path, and forcing it back through `active` would put a window in
  // the middle where the account works again.
  ban: {
    from: ['active', 'suspended'],
    to: 'banned',
    revokesSessions: true,
    activity: 'account_banned',
  },
  unban: { from: ['banned'], to: 'active', revokesSessions: false, activity: 'account_unbanned' },
  reinstate: {
    from: ['suspended'],
    to: 'active',
    revokesSessions: false,
    activity: 'account_reinstated',
  },
};

@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: UserStore,
    private readonly sessions: SessionService,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
    private readonly activity: ActivityTrailService,
  ) {}

  /* ------------------------------------------------------------------ reads */

  /** By id. Includes soft-deleted accounts — support has to be able to see one. */
  async findById(id: string): Promise<User | null> {
    return this.store.findById(id);
  }

  /**
   * By whatever the operator typed.
   *
   * A leading `+` means a phone number, anything else an address — the same
   * split `AdminDataRequestsController` makes, and it has to agree with it
   * exactly or one console finds an account the other cannot.
   */
  async findByIdentifier(identifier: string): Promise<User | null> {
    const trimmed = identifier.trim();
    return trimmed.startsWith('+')
      ? this.store.findByPhone(trimmed)
      : this.store.findByEmail(trimmed);
  }

  /**
   * The console's view of an account.
   *
   * No address and no number, by design — see the file header. `activeSessions`
   * is a count rather than the list, because "is anybody signed in" is the
   * support question and the device list belongs to the account's owner.
   */
  async summarise(user: User): Promise<AdminUserSummary> {
    const [roles, sessions] = await Promise.all([
      this.rbac.assignmentsFor(user.id),
      this.sessions.listActive(user.id),
    ]);

    return {
      id: user.id,
      userType: user.userType,
      status: user.status,
      displayName: user.displayName,
      country: user.country as AdminUserSummary['country'],
      locale: user.locale,
      emailVerified: user.emailVerifiedAt !== null,
      phoneVerified: user.phoneVerifiedAt !== null,
      hasEmail: user.emailIndex !== null,
      hasPhone: user.phoneIndex !== null,
      createdAt: user.createdAt.toISOString(),
      deletedAt: user.deletedAt === null ? null : user.deletedAt.toISOString(),
      restoreUntil: user.restoreUntil === null ? null : user.restoreUntil.toISOString(),
      activeSessions: sessions.length,
      roles,
    };
  }

  /* ----------------------------------------------------------------- writes */

  /**
   * Suspend, ban, unban or reinstate (`AUTH-7`).
   *
   * The status change and its `admin_audit` row are one transaction (CLAUDE.md);
   * the session revocation happens **after** the commit, for the reason
   * `SessionService.rotate` gives about reuse detection — a revocation inside a
   * transaction that then rolls back would leave an account logged out of a
   * suspension that never happened.
   */
  async changeStatus(input: {
    readonly actorId: string;
    readonly userId: string;
    readonly action: UserStatusAction;
    readonly reason: string;
  }): Promise<AdminUserSummary> {
    const { actorId, userId, action, reason } = input;

    if (actorId === userId) {
      throw new UserStatusRejectedError(
        'self',
        'An operator cannot change the status of their own account.',
      );
    }

    const user = await this.store.findById(userId);
    if (user === null) throw new UserStatusRejectedError('not_found', 'No such account.');

    // A deletion in flight is `AUTH-6`'s business and has its own restore path.
    // Suspending an account that is being erased would leave a status the
    // erasure job then overwrites, and reinstating one would undo a decision its
    // owner made.
    if (user.status === 'deleted' || user.deletedAt !== null) {
      throw new UserStatusRejectedError(
        'deleted',
        'That account is scheduled for deletion; use the deletion console.',
      );
    }

    const transition = TRANSITIONS[action];
    if (user.status === transition.to) {
      throw new UserStatusRejectedError('already', `That account is already ${transition.to}.`);
    }
    if (!transition.from.includes(user.status)) {
      throw new UserStatusRejectedError(
        'wrong_state',
        `A ${user.status} account cannot be ${action}ed.`,
      );
    }

    await this.dataSource.transaction(async (manager) => {
      await manager.update(User, { id: userId }, { status: transition.to });
      await this.audit.record(
        {
          actorId,
          action: USER_STATUS_AUDIT_ACTION,
          entityType: USER_AUDIT_ENTITY_TYPE,
          entityId: userId,
          before: { status: user.status },
          // The reason is on the row, not only in a log line: `admin_audit` is
          // append-only and is what an appeal is reviewed from.
          after: { status: transition.to, action, reason },
        },
        manager,
      );
    });

    if (transition.revokesSessions) {
      const revoked = await this.sessions.revokeAll(userId, 'account_status');
      this.logger.log(`${action} on ${userId} revoked ${revoked} session(s)`);
    }

    // `AUTH-8`. Best-effort by contract — a history failure never fails the
    // thing it records — and it carries the reason but never the operator: a
    // member of staff is not named in a user's own data export.
    await this.activity.record({
      userId,
      action: transition.activity,
      detail: reason,
    });

    // Re-read rather than patching the copy in hand: the row now carries an
    // `updated_at` this method did not set, and a console that showed a stale
    // one would be the first thing an operator distrusted.
    user.status = transition.to;
    return this.summarise((await this.store.findById(userId)) ?? user);
  }
}
