import 'server-only';

/**
 * Advertising ▸ Boosts/Spotlights (P87e · TASK-087e; feature map §11 row 12,
 * §26, §39, §40 Advertising ▸ Boosts/Spotlights; ADR-106).
 *
 * Three reads under `permission.ad.read`, each parsed with its contracts wire
 * schema (P51):
 *
 * - `GET /admin/ads/packages` — every promotion package, on sale or not, with
 *   every country price. This is the console TASK-095's line names for "the
 *   packages CRUD", built early because `EVT-10`'s Event Boost has **no other
 *   way to be put on sale**: `ad_packages` ships empty, so without this screen
 *   the feature is unreachable from any browser (P86c's rule).
 * - `GET /admin/ads/campaigns?kind=event_boost` — the boosts themselves. The
 *   review queue is Advertising ▸ Campaigns and stays TASK-095's; this one is
 *   read-only and links there.
 * - `GET /admin/ads/rules` — the `ads.*` keys resolved, with `unset` for a key
 *   nobody has written. Edited in Central Settings and **explained** here
 *   (P54), never restated.
 *
 * ## Two schemas that had no caller until now
 *
 * `AdCampaignPageSchema` and `AdPackageListSchema` were added at P87e because
 * the list routes answer `{items, total}` and `{items}` and the only existing
 * schema, `AdCampaignListSchema`, is `.strict()` and would refuse `total`. A
 * `.strict()` schema nothing parses with has already drifted — the sixth
 * sighting of that rule (PRD §12 q630).
 */

import {
  AdCampaignPageSchema,
  AdPackageListSchema,
  type AdCampaignPage,
  type AdCampaignKind,
  type AdCampaignStatus,
  type AdPackageList,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

/** Every package, active or not — an operator has to see what is off sale to put it back on. */
export async function adPackages(): Promise<ReadResult<AdPackageList>> {
  return parsed(await readApi<unknown>('/admin/ads/packages'), AdPackageListSchema);
}

export async function adCampaignPage(filter: {
  readonly kind?: AdCampaignKind | undefined;
  readonly status?: AdCampaignStatus | undefined;
  readonly limit?: number | undefined;
}): Promise<ReadResult<AdCampaignPage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/ads/campaigns${queryString({
        kind: filter.kind,
        status: filter.status,
        limit: filter.limit ?? 50,
        offset: 0,
      })}`,
    ),
    AdCampaignPageSchema,
  );
}

/** One `ads.*` key as the API resolved it; `unset` means nobody has written a row. */
export const AdRuleSchema = z
  .object({ key: z.string(), value: z.unknown(), unset: z.boolean() })
  .strict();
export type AdRule = z.infer<typeof AdRuleSchema>;

const AdRulesSchema = z.object({ keys: z.array(AdRuleSchema) }).strict();

export async function adRules(): Promise<ReadResult<{ keys: AdRule[] }>> {
  return parsed(await readApi<unknown>('/admin/ads/rules'), AdRulesSchema);
}
