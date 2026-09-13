/**
 * `PROFILE_NAMES`, implemented — one indexed `IN` over `profiles`.
 *
 * The port's header carries the design; what is worth saying here is the two
 * things this does *not* do.
 *
 * **It does not create a profile row.** `ProfileStore.ensure` exists for
 * writers; a lookup that materialised a row for every id it was asked about
 * would let a caller with a list of guessed uuids populate the table.
 *
 * **It does not fail.** An unreachable database answers with an empty map,
 * logged, because every caller uses the name as a *label* and has a fallback
 * for the id it does not find. A notification that failed to send because a
 * name lookup was unwell would be the outage an advisory read caused.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import { Profile } from '../entities/profile.entity.js';
import type { ProfileNameLookup } from './profile-names.port.js';

@Injectable()
export class ProfileNamesService implements ProfileNameLookup {
  private readonly logger = new Logger(ProfileNamesService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async displayNamesOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();

    try {
      const rows = await this.dataSource
        .getRepository(Profile)
        .find({ where: { userId: In(distinct) }, select: { userId: true, displayName: true } });

      return new Map(
        rows.flatMap((row) =>
          row.displayName === null || row.displayName.trim().length === 0
            ? []
            : [[row.userId, row.displayName] as const],
        ),
      );
    } catch (error) {
      this.logger.warn(
        `could not read display names for ${distinct.length} account(s): ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return new Map();
    }
  }
}
