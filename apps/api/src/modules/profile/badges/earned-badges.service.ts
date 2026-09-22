/**
 * `EARNED_BADGES`, answered from `ProfileStore`. See the port for the two rules.
 *
 * No `admin_audit` row: that log is administrators' actions, and a rule engine
 * is not one. The row itself records the decision — `granted_by`/`revoked_by`
 * null and the rule's reason — and `profile.updated` (`change: 'badge'`) tells
 * the indexer and the profile cache, as an administrator's grant does.
 */

import { Injectable } from '@nestjs/common';
import { badgeDefinition, type BadgeKey } from '@jeiger/contracts';

import { ProfileEvents } from '../profile.events.js';
import { ProfileStore } from '../profile.store.js';
import type { EarnedBadgeOutcome, EarnedBadgesPort } from './earned-badges.port.js';

@Injectable()
export class EarnedBadgesService implements EarnedBadgesPort {
  constructor(
    private readonly store: ProfileStore,
    private readonly events: ProfileEvents,
  ) {}

  async setEarned(
    userId: string,
    badgeKey: BadgeKey,
    earned: boolean,
    reason: string,
  ): Promise<EarnedBadgeOutcome> {
    if (badgeDefinition(badgeKey)?.awardedBy !== 'earned') {
      throw new Error(`"${badgeKey}" is not an earned badge; a rule engine may not set it.`);
    }

    const current = await this.store.badge(userId, badgeKey);
    const held = current?.status === 'active';
    if (held === earned) return 'unchanged';

    if (earned) {
      // An administrator took it away; that decision stands.
      if (current !== null && current.revokedBy !== null) return 'unchanged';
      await this.store.grantBadge({ userId, badgeKey, reason, grantedBy: null });
    } else {
      // An administrator gave it; only an administrator takes it back.
      if (current !== null && current.grantedBy !== null) return 'unchanged';
      if (!(await this.store.revokeBadge(userId, badgeKey, reason, null))) return 'unchanged';
    }

    await this.events.publish({ userId, change: 'badge', subjectKey: badgeKey });
    return earned ? 'granted' : 'revoked';
  }

  async heldAmong(userId: string, badgeKeys: readonly BadgeKey[]): Promise<readonly BadgeKey[]> {
    if (badgeKeys.length === 0) return [];
    const wanted = new Set<string>(badgeKeys);
    const rows = await this.store.badges(userId);
    return rows
      .filter((row) => row.status === 'active' && wanted.has(row.badgeKey))
      .map((row) => row.badgeKey as BadgeKey);
  }
}
