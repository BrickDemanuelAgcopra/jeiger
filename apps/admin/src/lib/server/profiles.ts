import 'server-only';

/**
 * The Profiles console's reads (`PROF-3`, `TAX-2`, feature map §2, §40).
 *
 * ## The row type is the shared schema, not a restatement
 *
 * `ProfileField` is already a zod-inferred type in `@jeiger/contracts` and
 * `GET /admin/profile-fields` serves exactly it — so unlike `AdminFlag`, which
 * had to compose an envelope, this module has nothing to declare. Restating it
 * would be a second place for `options` to stop being a discriminated union.
 *
 * ## It is read here and parsed here
 *
 * The Field Catalog screen renders `options` by its `source` discriminant and
 * `regionRules` as three country lists. Both are shapes an editor writes back,
 * so a payload that has drifted must fail loudly rather than render as an empty
 * list — which would look exactly like "this field has no options" and would
 * invite somebody to add some. `ProfileFieldSchema` is applied to every row for
 * that reason, and the same reason `lib/server/audit.ts` parses its page.
 */

import {
  AdminRecommendationRulesSchema,
  ProfileFieldSchema,
  type AdminRecommendationRules,
  type ProfileField,
} from '@jeiger/contracts';

import { readApi, type ReadResult } from '@/lib/server/read';

export type { ProfileField };

/**
 * Every catalogued field, in `position` order.
 *
 * The catalogue is seeded from `PROFILE_FIELDS` in `@jeiger/contracts` and is
 * not open-ended: an administrator edits labels, limits, regions and status,
 * and cannot add or remove a field. That is `ProfileFieldUpdateSchema`'s rule —
 * `key` and `type` are absent from it because a stored answer is shaped by the
 * type, so changing one would reinterpret every answer already given.
 */
export async function listProfileFields(): Promise<ReadResult<ProfileField[]>> {
  const result = await readApi<unknown>('/admin/profile-fields');
  if (!result.ok) return result;

  const parsed = ProfileFieldSchema.array().safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/** One field, for a deep link from the audit log. */
export async function getProfileField(id: string): Promise<ReadResult<ProfileField>> {
  const result = await readApi<unknown>(`/admin/profile-fields/${encodeURIComponent(id)}`);
  if (!result.ok) return result;

  const parsed = ProfileFieldSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/**
 * `PROF-6` explained: the flag, the link rules and the referral figures
 * (P87d · feature map §2 row 22's Super Admin column).
 *
 * Parsed with the contracts wire schema, the `dating.ts` arrangement — a
 * `.strict()` schema nothing parses with has already drifted, which P51 wrote
 * down and P85e caught for the fifth time. A drifted shape reads here as
 * "unavailable" rather than drawing a wrong figure.
 */
export async function recommendationRules(): Promise<ReadResult<AdminRecommendationRules>> {
  const result = await readApi<unknown>('/admin/profile/recommendations');
  if (!result.ok) return result;

  const parsed = AdminRecommendationRulesSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

/*
 * `bySection` and `catalogConsumers` used to live here. They are pure functions
 * over an array of fields — no fetch, no cookie — so they moved to
 * `lib/profile-fields.ts` and are re-exported, for the reason
 * `lib/read-failure.ts` records: a `server-only` module is untestable in a plain
 * Vitest process and unreachable from a Client Component, and neither applies to
 * a sort.
 */
export { bySection, catalogConsumers } from '@/lib/profile-fields';
