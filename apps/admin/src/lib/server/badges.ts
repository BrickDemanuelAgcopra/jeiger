import 'server-only';

/**
 * Who holds a recognition (`PROF-5`, `REV-3`, feature map §16, §30, §40 Users ▸
 * Elite/Recognitions · P85e · TASK-085e).
 *
 * ## The two reads this console needed and the API did not have
 *
 * `/admin/users/:userId/badges` has answered "what does this person hold" since
 * P18, and its own header said there was deliberately no route for the other
 * direction: "there is no 'everyone who holds Elite' route here — that is a
 * list §40 files under Users, and P31 builds the console that needs it." P31
 * could not build it, so the cohort shipped as a sentence naming a future task.
 * P85e added `GET /admin/badges` and `GET /admin/badges/:badgeKey/holders`, and
 * this is their reader.
 *
 * Both are `permission.user.read` — the key §40 already gives the node, and the
 * one the per-account read next door carries. Granting and revoking stay behind
 * `permission.badge.manage` on the account's own page, because §16 makes a
 * recognition an *award*: a moderator who can remove a photograph should not
 * thereby be able to hand out Elite.
 *
 * Parsed with the contracts schemas, which nothing had parsed with before.
 */

import { BadgeHolderPageSchema, BadgeTallySchema, type BadgeKey } from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type { BadgeHolder, BadgeHolderPage, BadgeTally } from '@jeiger/contracts';

/** How many accounts hold each catalogued badge, and how many once did. */
export async function badgeTally(): Promise<ReadResult<z.infer<typeof BadgeTallySchema>[]>> {
  return parsed(await readApi<unknown>('/admin/badges'), z.array(BadgeTallySchema));
}

export const BADGE_HOLDER_PAGE_SIZE = 50;

/**
 * One page of the accounts holding a badge.
 *
 * `status` omitted lists everybody who has ever held it, revocations included —
 * which is what an appeal asks about, and the reason a revoked badge keeps its
 * row instead of being deleted.
 */
export async function badgeHolders(
  badgeKey: BadgeKey,
  options: { readonly status?: 'active' | 'revoked'; readonly offset?: number } = {},
): Promise<ReadResult<z.infer<typeof BadgeHolderPageSchema>>> {
  return parsed(
    await readApi<unknown>(
      `/admin/badges/${encodeURIComponent(badgeKey)}/holders${queryString({
        status: options.status,
        limit: BADGE_HOLDER_PAGE_SIZE,
        offset: options.offset ?? 0,
      })}`,
    ),
    BadgeHolderPageSchema,
  );
}

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}
