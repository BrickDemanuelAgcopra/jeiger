/**
 * "Member since" — the one profile statistic `identity` owns (feature map §2).
 *
 * `users.created_at` is this module's column and `modules/profile` may not read
 * it, so the registration goes the other way: `ProfileStatRegistry` is the seam
 * and this registers into it in its own `onModuleInit`, exactly as
 * `IdentityDataRightsContributor` registers into `DataRightsRegistry`.
 *
 * **The value is a date, not a timestamp.** "Member since March 2024" is what a
 * profile shows; the hour an account was created is an operational fact and
 * putting it on a public profile would leak a signup pattern for no benefit.
 * `YYYY-MM-DD` rather than `YYYY-MM` because a client can shorten a date and
 * cannot lengthen one.
 *
 * **A soft-deleted account still has one.** The row is only read for a profile
 * that is being rendered, and a profile that is being rendered is one the
 * privacy rules already admitted.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { ProfileStatRegistry } from '../../profile/stats/profile-stat.registry.js';
import { User } from '../entities/user.entity.js';

/** The key `profile.visible_stats` names. */
export const MEMBER_SINCE_STAT = 'member_since';

@Injectable()
export class MemberSinceContributor implements OnModuleInit {
  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    private readonly registry: ProfileStatRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      key: MEMBER_SINCE_STAT,
      valueFor: async (userId) => this.valueFor(userId),
    });
  }

  private async valueFor(userId: string): Promise<string | null> {
    const user = await this.users.findOne({
      where: { id: userId },
      select: { id: true, createdAt: true },
    });
    // `null` rather than a fabricated date: an account that is not there has no
    // membership date, and the registry omits the statistic entirely.
    return user === null ? null : user.createdAt.toISOString().slice(0, 10);
  }
}
