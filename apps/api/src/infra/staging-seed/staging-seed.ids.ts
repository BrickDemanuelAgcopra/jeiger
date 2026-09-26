/**
 * Deterministic uuids for the staging fixture.
 *
 * P41 · TASK-041a. The scheme `infra/database/scripts/seed-load-fixture.ts`
 * already uses, lifted here because three contributors now need it and a second
 * copy of an id scheme is a way for two of them to disagree.
 *
 * ## Why the ids are derived rather than generated
 *
 * Two properties, and both are load-bearing.
 *
 * **A rerun is an upsert.** `db:seed:staging` runs on every release as a Helm
 * post-install hook. With generated keys the second run writes a second fixture
 * — six more products every deploy — and the first person to notice is whoever
 * wonders why staging has ninety of them.
 *
 * **A forward reference is possible.** `products.images` holds media ids, and
 * `media.owner_id` holds the product id: whichever is inserted first must
 * already know the other's key. With derived ids neither contributor waits for
 * the other, and neither has to own the other's identifiers.
 *
 * The shape is a valid v4-looking uuid whose last group is the index in decimal,
 * so a row is legible in `psql` output: `5eed0003-0000-4000-8000-000000000004`
 * is media 4.
 */

/** The kinds that have their own id space. The first group keeps them apart. */
export const SEED_ID_KINDS = ['business', 'product', 'media', 'fee'] as const;
export type SeedIdKind = (typeof SEED_ID_KINDS)[number];

/**
 * The first group, per kind.
 *
 * Hexadecimal, obviously — `s0000001` is not a uuid and PostgreSQL says so
 * ("invalid input syntax for type uuid"), which is how the first run of this
 * failed. `5eed` reads as "seed" in the hex alphabet and keeps this space
 * visibly distinct from the load fixture's `f0000…` in `psql` output.
 */
const KIND_PREFIX: Readonly<Record<SeedIdKind, string>> = {
  business: '5eed0001',
  product: '5eed0002',
  media: '5eed0003',
  /** TASK-092d · staging `fee_schedule` fixtures. */
  fee: '5eed0004',
};

/**
 * The deterministic id for one fixture row.
 *
 * Distinct from the load fixture's `f0000…` space on purpose: the two are
 * different fixtures with different lifetimes, and `CLEAN=1
 * db:seed:load` must not be able to delete a staging account's business.
 */
export function seedId(kind: SeedIdKind, index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 999_999_999_999) {
    throw new RangeError(`seedId index must be a non-negative integer under 1e12; got ${index}`);
  }
  return `${KIND_PREFIX[kind]}-0000-4000-8000-${String(index).padStart(12, '0')}`;
}
