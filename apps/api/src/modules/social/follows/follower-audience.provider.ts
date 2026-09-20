/**
 * What `modules/social` binds behind {@link FOLLOWER_AUDIENCE} (P82 · `PAGE-1`).
 *
 * Thin on purpose: the port is two questions, and everything interesting about
 * them is in `FollowStore.followerKeysetPage` and in the cursor encoding below.
 *
 * **The cursor is base64url of `<iso>|<uuid>`.** Opaque to the caller, which is
 * the point — a fan-out that could construct its own cursor could walk somebody
 * else's followers — and cheap to read in a log when a walk goes wrong. A
 * cursor that does not parse restarts the walk rather than throwing: it is our
 * own string, so a bad one is our bug, and killing a promotion over it would
 * turn a formatting mistake into a post nobody hears about.
 */

import { Injectable } from '@nestjs/common';
import type { FollowTargetType } from '@jeiger/contracts';

import type { FollowerAudiencePort, FollowerPage } from './follower-audience.port.js';
import { FollowStore } from './follow.store.js';

/** `<iso>|<uuid>`, base64url. */
function encodeCursor(createdAt: Date, followerId: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${followerId}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string | null): { createdAt: Date; followerId: string } | null {
  if (cursor === null) return null;
  try {
    const [iso, followerId] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    if (iso === undefined || followerId === undefined) return null;
    const createdAt = new Date(iso);
    return Number.isNaN(createdAt.getTime()) ? null : { createdAt, followerId };
  } catch {
    return null;
  }
}

@Injectable()
export class FollowerAudienceSource implements FollowerAudiencePort {
  constructor(private readonly follows: FollowStore) {}

  countFollowers(targetType: FollowTargetType, targetId: string): Promise<number> {
    return this.follows.countFollowers(targetType, targetId);
  }

  async followerPage(
    targetType: FollowTargetType,
    targetId: string,
    cursor: string | null,
    limit: number,
  ): Promise<FollowerPage> {
    const rows = await this.follows.followerKeysetPage(
      targetType,
      targetId,
      decodeCursor(cursor),
      limit,
    );

    const last = rows.at(-1);
    return {
      ids: rows.map((row) => row.followerId),
      // A short page is the end of the walk. Asking for one more page that
      // comes back empty would be a round trip per promotion for nothing.
      nextCursor:
        rows.length < limit || last === undefined
          ? null
          : encodeCursor(last.createdAt, last.followerId),
    };
  }
}
