/**
 * Which capabilities one audience's plans may grant (`PLAN-2`, feature map §29).
 *
 * `FEATURE_KEY_META` in `@jeiger/contracts` is the only place the key-to-kind
 * and key-to-audience mapping exists, so the grid derives its columns from it
 * rather than carrying a list that would drift. Pure — see
 * `lib/read-failure.ts` for why that means it is not behind `server-only`.
 */

import {
  FEATURE_KEY_META,
  type FeatureAudience,
  type FeatureKey,
  type FeatureKind,
} from '@jeiger/contracts';

/**
 * What a cell of each kind looks like, shown as the matrix input's placeholder.
 *
 * A `boolean` cell is a bare `true`, not an object — `BooleanEntitlementSchema`
 * is `z.boolean()`. That is the shape somebody gets wrong first, and a
 * placeholder is cheaper than a refusal they have to read. Each one must parse
 * with its kind's schema (`entitlement-matrix.test.ts`): the quota's said
 * `"month"` until TASK-124b, and copying it was refused.
 */
export const ENTITLEMENT_TEMPLATES: Readonly<Record<FeatureKind, string>> = {
  boolean: 'true',
  limit: '{"limit":5}',
  quota: '{"limit":5,"period":"monthly"}',
};

/** A feature key with the metadata the grid needs: its kind and its audiences. */
export interface MatrixKey {
  readonly key: FeatureKey;
  readonly kind: FeatureKind;
  readonly audience: readonly FeatureAudience[];
}

/**
 * The keys one audience's plans may grant, in catalogue order.
 *
 * §29 splits the builder by audience, and offering a consumer plan the business
 * keys would be offering a grant the resolver ignores — `FEATURE_KEY_META` is
 * the only place that mapping exists, so the grid derives its columns from it
 * rather than carrying a list.
 */
export function keysForAudience(audience: FeatureAudience): readonly MatrixKey[] {
  return Object.entries(FEATURE_KEY_META)
    .filter(([, meta]) => meta.audience.includes(audience))
    .map(([key, meta]) => ({ key: key as FeatureKey, kind: meta.kind, audience: meta.audience }));
}

/** The subset of those keys that are quotas — what §40's *Quotas* node is. */
export function quotaKeys(audience: FeatureAudience): readonly MatrixKey[] {
  return keysForAudience(audience).filter((entry) => entry.kind === 'quota');
}

/**
 * TASK-092i · a sentence under the cells whose effect is not visible from the
 * key alone (feature map §39 "Premium value drivers"). Each names what reads
 * the grant, because a boolean cell that switches something on elsewhere is
 * otherwise indistinguishable from one nothing reads. Held to the catalogue by
 * `test/unit/value-driver-consoles.test.ts`.
 */
export const ENTITLEMENT_KEY_NOTES: Readonly<Partial<Record<FeatureKey, string>>> = {
  early_access:
    'Admits this plan’s subscribers to every feature flag targeted {"earlyAccess": true} (System ▸ Feature Flags). No plan holds it by default (PRD §12 q822).',
  'support.priority':
    'Files this plan’s support requests in the priority queue, ahead of standard ones (System ▸ Support Console). Decided when a request is filed and kept.',
  'ads.free':
    'Hides advertising; a “remove ads” prompt is credited when a checkout for a plan granting it carries one (Analytics ▸ Revenue).',
};
