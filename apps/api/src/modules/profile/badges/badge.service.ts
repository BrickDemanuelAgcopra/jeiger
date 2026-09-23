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
 * **This service awards nothing automatically, and three engines now do.**
 * §16's Super Admin column asks for a "Rule engine, thresholds,
 * approve/revoke"; this is the approve/revoke half. `BadgeDefinition.awardedBy`
 * records where each badge is *expected* to come from, and the prompts that
 * claimed those rows have landed: the organizer reputation pass (P50), the RPS
 * standings job (P64) and the reviewer recognition pass (P85c) all write
 * through `EARNED_BADGES`, Meetup+ follows a subscription (P26) and the two
 * identity badges follow a review (P70).
 *
 * They coexist with this service on one rule: **an administrator's decision
 * outranks an engine's**, enforced by every engine writing through a port that
 * never sets `granted_by` or `revoked_by`. So a badge granted here stays
 * granted and one revoked here stays revoked, whatever tonight's pass
 * concludes — which is what `awardedBy` is for on the console (P85e): it tells
 * an operator whether the remedy for a wrong badge is this form or a
 * threshold.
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
  BADGES,
  badgeDefinition,
  type AdminUserBadge,
  type BadgeHolderPage,
  type BadgeKey,
  type BadgeStatus,
  type BadgeTally,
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

  /**
   * How many accounts hold each catalogued badge (P85e).
   *
   * Driven by `BADGES` rather than by the rows, so a badge nobody holds is a
   * zero rather than a missing line: "how many people are Elite Black" has the
   * answer `0` and not silence, and a recognition that has fallen out of use
   * does not disappear from the console that manages it.
   *
   * An uncatalogued `badge_key` is dropped. The column is `text` and the
   * service only ever writes a catalogued key, so a row with one is a database
   * somebody has edited by hand — counting it under a label this build does not
   * have would be inventing a recognition.
   */
  async tally(): Promise<BadgeTally[]> {
    const counts = await this.store.badgeCounts();
    const active = new Map<string, number>();
    const revoked = new Map<string, number>();
    for (const row of counts) {
      (row.status === 'revoked' ? revoked : active).set(row.badgeKey, row.count);
    }
    return BADGES.map((entry) => ({
      badgeKey: entry.key,
      label: entry.label,
      awardedBy: entry.awardedBy,
      active: active.get(entry.key) ?? 0,
      revoked: revoked.get(entry.key) ?? 0,
    }));
  }

  /** One page of the accounts holding a badge, newest grant first (P85e). */
  async holders(
    badgeKey: BadgeKey,
    status: BadgeStatus | undefined,
    page: { limit: number; offset: number },
  ): Promise<BadgeHolderPage> {
    const { rows, total } = await this.store.badgeHolders(badgeKey, status, page);
    return {
      // `Object.assign` onto the fresh object `toAdminBadge` already built,
      // rather than spreading it into a second one per row (`no-map-spread`).
      items: rows.map((row) =>
        Object.assign(toAdminBadge(row), {
          userId: row.userId,
          displayName: row.displayName,
        }),
      ),
      total,
    };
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
