/**
 * The catalogue as `plans` rows — draft, unpriced, and granting nothing.
 *
 * One function with two callers, as `insertConfigDefaults` and
 * `insertFlagDefaults` have: the migration that creates the table seeds it, so
 * a freshly migrated database shows all fourteen `PLAN-1` plans in the builder,
 * and `pnpm db:seed` applies it again so a plan added to the catalogue later
 * reaches existing databases without a migration of its own.
 *
 * `ON CONFLICT (slug) DO NOTHING`, not an upsert. The reason is the one the
 * flag seeder gives and it matters more here: an upsert would reset a plan's
 * price, status and eligibility to the catalogue's blanks on the next rolling
 * update — un-selling a product, silently, during a deploy.
 *
 * **It seeds no `entitlements` rows, and that is the point.** Feature map §29
 * names the plans and lists every capability the matrix must cover; it states
 * no cell, no quota number and no price. Those are administrator decisions, so
 * they are written through the builder rather than guessed here. The
 * consequence — every gated capability denies with reason `plan` on a fresh
 * database — is deliberate and is asserted by `plan-defaults.test.ts`. See
 * PRD §12 question 33 and ADR-021.
 */

import { PLAN_CATALOGUE } from '@jeiger/contracts';

import type { ParameterisedQuery } from '../../../config/seed/config-defaults.js';

export interface PlanDefaultRow {
  readonly slug: string;
  readonly audience: string;
  readonly name: string;
  readonly description: string;
  readonly isDefault: boolean;
}

/** How many plans the catalogue ships. Printed by `db:seed`. */
export const PLAN_COUNT = PLAN_CATALOGUE.length;

/** Every catalogued plan, at its shipped state. */
export function planDefaultRows(): PlanDefaultRow[] {
  return PLAN_CATALOGUE.map((plan) => ({
    slug: plan.slug,
    audience: plan.audience,
    name: plan.name,
    description: plan.description,
    isDefault: plan.isDefault,
  }));
}

/**
 * Insert the catalogue, leaving any existing row alone.
 *
 * One statement with an `unnest`, like the other three seeders: fourteen
 * round-trips inside a migration's transaction is fourteen chances for the
 * pre-deploy job to time out on a slow link.
 *
 * Two details of the shipped state are decisions rather than blanks.
 *
 * `interval` is `lifetime` for every seeded plan. A draft has no billing
 * cadence to speak of, and the audience default must be `lifetime` (it never
 * renews — nobody bought it), so seeding anything else would either be a guess
 * or would violate the constraint on the two default rows.
 *
 * `status` is **`active` for the two free tiers and `draft` for the other
 * twelve**. `PLAN-1` names "Free" and "Free page" and they are free by
 * definition, so there is no pricing decision standing between them and being
 * live — and the resolver only treats an `active` plan as an audience default,
 * so seeding them `draft` would give every account no plan at all. The twelve
 * paid tiers stay `draft` precisely because their price is a decision nobody
 * has made.
 */
export async function insertPlanDefaults(executor: ParameterisedQuery): Promise<void> {
  const rows = planDefaultRows();
  if (rows.length === 0) return;

  await executor.query(
    `INSERT INTO plans (slug, audience, name, description, interval, status, is_default)
     SELECT slug, audience, name, description, 'lifetime',
            CASE WHEN is_default THEN 'active' ELSE 'draft' END, is_default
       FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::boolean[])
              AS t(slug, audience, name, description, is_default)
     ON CONFLICT (slug) DO NOTHING`,
    [
      rows.map((row) => row.slug),
      rows.map((row) => row.audience),
      rows.map((row) => row.name),
      rows.map((row) => row.description),
      rows.map((row) => row.isDefault),
    ],
  );
}
