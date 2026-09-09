/**
 * Badges (`PROF-5`, feature map §2 "Badge manager", §16 "approve/revoke").
 *
 * Three decisions.
 *
 * **Every row is an administrator's decision, with a reason, inside a
 * transaction that also writes `admin_audit`.** CLAUDE.md requires the audit
 * write to be in the same transaction as the mutation it records, and that is
 * what `record(..., manager)` here is: a grant that committed without its audit
 * row would be a badge nobody can explain.
 *
 * **Nothing is awarded automatically.** §16's Super Admin column asks for a
 * "Rule engine, thresholds, approve/revoke" and this is the second half only.
 * `BadgeDefinition.awardedBy` records where each badge is *expected* to come
 * from — `earned` for the recognitions (P22), `plan` for Meetup+ (P26),
 * `verification` for the two identity badges (P70) — so those prompts claim
 * their rows rather than inventing a second table. Until then an operator
 * grants them by hand, which is what the console is for.
 *
 * **A revocation keeps the row.** `status = 'revoked'` with a reason and a
 * timestamp, because "did this account ever hold Elite?" is the question an
 * appeal asks, and because re-granting is then the same row rather than a
 * second history nobody joins.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  badgeDefinition,
  type AdminUserBadge,
  type BadgeKey,
  type UserBadge,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import type { UserBadgeRow } from '../entities/user-badge.entity.js';
import { PROFILE_AUDIT_ACTIONS, PROFILE_ENTITY_TYPES } from '../profile.constants.js';
import { ProfileEvents } from '../profile.events.js';
import { ProfileStore } from '../profile.store.js';

/** The account does not hold this badge, so there is nothing to revoke. */
export class BadgeNotHeldError extends Error {
  constructor(badgeKey: string) {
    super(`That account does not hold "${badgeKey}".`);
    this.name = 'BadgeNotHeldError';
  }
}

@Injectable()
export class BadgeService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ProfileStore,
    private readonly audit: AuditService,
    private readonly events: ProfileEvents,
  ) {}

  /**
   * The badges a profile displays.
   *
   * Active only, and with no reason and no actor — a badge on a public profile
   * says "Elite", not "granted by operator 4f2 because ticket 8871".
   */
  async activeFor(userId: string): Promise<UserBadge[]> {
    const rows = await this.store.badges(userId);
    return rows.filter((row) => row.status === 'active').map((row) => toBadge(row));
  }

  /** The console's list: every badge ever held, with who decided and why. */
  async allFor(userId: string): Promise<AdminUserBadge[]> {
    const rows = await this.store.badges(userId);
    return rows.map((row) => toAdminBadge(row));
  }

  /** Grant, or restore a revoked badge. Idempotent on an already-held one. */
  async grant(
    userId: string,
    badgeKey: BadgeKey,
    reason: string,
    actorId: string,
  ): Promise<AdminUserBadge> {
    const before = await this.store.badge(userId, badgeKey);

    const row = await this.dataSource.transaction(async (manager) => {
      const granted = await this.store.grantBadge(
        { userId, badgeKey, reason, grantedBy: actorId },
        manager,
      );

      await this.audit.record(
        {
          actorId,
          action: PROFILE_AUDIT_ACTIONS.badgeGrant,
          entityType: PROFILE_ENTITY_TYPES.userBadge,
          entityId: userId,
          before: before === null ? null : auditShape(before),
          after: auditShape(granted),
        },
        manager,
      );

      return granted;
    });

    await this.events.publish({
      userId,
      change: 'badge',
      actorId,
      byAdmin: true,
      subjectKey: badgeKey,
    });

    return toAdminBadge(row);
  }

  /** Take a badge away. 404 when the account does not hold it. */
  async revoke(
    userId: string,
    badgeKey: BadgeKey,
    reason: string,
    actorId: string,
  ): Promise<AdminUserBadge> {
    const before = await this.store.badge(userId, badgeKey);
    if (before === null || before.status !== 'active') throw new BadgeNotHeldError(badgeKey);

    const row = await this.dataSource.transaction(async (manager) => {
      const revoked = await this.store.revokeBadge(userId, badgeKey, reason, actorId, manager);
      // Lost a race with another operator revoking the same badge. The audit
      // row must not claim a change that did not happen.
      if (!revoked) throw new BadgeNotHeldError(badgeKey);

      const after = await this.store.badge(userId, badgeKey, manager);
      if (after === null) throw new BadgeNotHeldError(badgeKey);

      await this.audit.record(
        {
          actorId,
          action: PROFILE_AUDIT_ACTIONS.badgeRevoke,
          entityType: PROFILE_ENTITY_TYPES.userBadge,
          entityId: userId,
          before: auditShape(before),
          after: auditShape(after),
        },
        manager,
      );

      return after;
    });

    await this.events.publish({
      userId,
      change: 'badge',
      actorId,
      byAdmin: true,
      subjectKey: badgeKey,
    });

    return toAdminBadge(row);
  }
}

/** The console's row: the profile's badge, plus who decided and why. */
function toAdminBadge(row: UserBadgeRow): AdminUserBadge {
  return {
    ...toBadge(row),
    grantedBy: row.grantedBy,
    revokedBy: row.revokedBy,
    reason: row.reason,
  };
}

/**
 * The label comes from the catalogue, not the row.
 *
 * So renaming "Elite" to "Elite Gold" is a code change reviewed once rather
 * than an `UPDATE` across every account that holds one — the same reason
 * `notification_templates` keys and copy are separate.
 */
function toBadge(row: UserBadgeRow): UserBadge {
  return {
    badgeKey: row.badgeKey,
    label: badgeDefinition(row.badgeKey)?.label ?? row.badgeKey,
    status: row.status,
    grantedAt: row.grantedAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

/** What goes in `admin_audit`'s before/after — the row, minus nothing. */
function auditShape(row: UserBadgeRow): Record<string, unknown> {
  return {
    badgeKey: row.badgeKey,
    status: row.status,
    reason: row.reason,
    grantedBy: row.grantedBy,
    grantedAt: row.grantedAt.toISOString(),
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}
