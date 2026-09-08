/**
 * `plans`, `entitlements`, `user_subscriptions` and `quotas` — PDD §5.2, PRD
 * `PLAN-1`, `PLAN-2`.
 *
 * Five properties this migration establishes, each of which the resolver leans
 * on and none of which it could enforce on its own:
 *
 * 1. **At most one default plan per audience**, through a partial unique index
 *    on `(audience) WHERE is_default`. PDD §5.3 makes effective entitlements the
 *    union of the plans an account holds, and the audience default is the plan
 *    every account holds without a row in `user_subscriptions`. Two of them
 *    would make "the free tier" a question with two answers, resolved
 *    differently depending on row order.
 *
 * 2. **A sellable plan has a price.** `plans_price_check` refuses an `active`
 *    plan with no `price_json` unless it is the audience default — which is
 *    free by definition. Without it the catalogue's own seeded drafts could be
 *    switched on with no price by one careless `UPDATE`.
 *
 * 3. **`entitlements` is keyed on `(plan_id, feature_key)`**, so a plan cannot
 *    state two different grants for one capability. That is what lets the
 *    resolver merge *across* plans without also having to merge within one.
 *
 * 4. **Neither `user_subscriptions.user_id` nor `quotas.user_id` has a foreign
 *    key**, and this is the same deliberate omission `user_roles` carries:
 *    `AUTH-6` erasure removes these rows through `DataRightsRegistry`, because
 *    `ErasureService` deletes the `users` row *last* on purpose. A cascade would
 *    make this module's rows the one thing that survives a partial erasure.
 *
 * 5. **`quotas.used` cannot go negative.** The interceptor releases a consumed
 *    quota when a handler throws, and a release that outran its consume would
 *    otherwise hand somebody an unbounded allowance.
 *
 * `plans` is seeded from the same `insertPlanDefaults` that `pnpm db:seed`
 * calls, so a freshly migrated database shows all fourteen `PLAN-1` plans in
 * the builder. **`entitlements` ships empty**, which means this migration grants
 * nothing to anybody: on a fresh database every gated capability denies with
 * reason `plan` until an administrator writes the matrix. That is the
 * reversible direction, and it is the whole of PRD §12 question 33.
 */

import type { MigrationInterface, QueryRunner } from 'typeorm';

import { insertPlanDefaults } from '../modules/entitlement/plans/seed/plan-defaults.js';

export class CreatePlansAndQuotas1789000700000 implements MigrationInterface {
  name = 'CreatePlansAndQuotas1789000700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE plans (
        id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
        slug                text        NOT NULL,
        audience            text        NOT NULL,
        name                text        NOT NULL,
        description         text,
        price_json          jsonb,
        interval            text        NOT NULL,
        geo_pricing_json    jsonb       NOT NULL DEFAULT '{}'::jsonb,
        trial_days          smallint    NOT NULL DEFAULT 0,
        intro_offer_json    jsonb,
        addons_json         uuid[]      NOT NULL DEFAULT '{}'::uuid[],
        upgrade_path        uuid,
        grace_days          smallint    NOT NULL DEFAULT 0,
        tax_json            jsonb,
        category_eligibility uuid[]     NOT NULL DEFAULT '{}'::uuid[],
        country_eligibility text[]      NOT NULL DEFAULT '{}'::text[],
        store_products_json jsonb,
        status              text        NOT NULL DEFAULT 'draft',
        is_default          boolean     NOT NULL DEFAULT false,
        updated_by          uuid,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT plans_pkey PRIMARY KEY (id),
        CONSTRAINT plans_slug_unique UNIQUE (slug),
        CONSTRAINT plans_slug_shape CHECK (slug ~ '^[a-z][a-z0-9_]{1,60}$'),
        CONSTRAINT plans_audience_check CHECK (audience IN ('consumer', 'business', 'organizer')),
        CONSTRAINT plans_interval_check
          CHECK (interval IN ('weekly', 'monthly', 'annual', 'lifetime')),
        CONSTRAINT plans_status_check CHECK (status IN ('draft', 'active', 'retired')),
        CONSTRAINT plans_trial_days_check CHECK (trial_days >= 0),
        CONSTRAINT plans_grace_days_check CHECK (grace_days >= 0),
        -- Property 2. A plan that is on sale has a price, unless it is the free
        -- tier every account of its audience already holds.
        CONSTRAINT plans_price_check
          CHECK (status <> 'active' OR is_default OR price_json IS NOT NULL),
        -- The audience default never renews, because nobody bought it: any other
        -- interval would put a renewal date on an account with no subscription.
        CONSTRAINT plans_default_interval_check
          CHECK (NOT is_default OR interval = 'lifetime')
      )
    `);

    // Property 1. Partial, so the twelve non-default plans are unconstrained.
    await queryRunner.query(
      `CREATE UNIQUE INDEX plans_default_per_audience ON plans (audience) WHERE is_default`,
    );
    await queryRunner.query(`CREATE INDEX plans_audience_status_idx ON plans (audience, status)`);

    await queryRunner.query(`
      CREATE TABLE entitlements (
        plan_id     uuid        NOT NULL,
        feature_key text        NOT NULL,
        value_json  jsonb       NOT NULL,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT entitlements_pkey PRIMARY KEY (plan_id, feature_key),
        CONSTRAINT entitlements_plan_fk FOREIGN KEY (plan_id)
          REFERENCES plans (id) ON DELETE CASCADE
      )
    `);

    // "Which plans grant this capability" — the query behind an upgrade path,
    // run on every `plan` denial.
    await queryRunner.query(
      `CREATE INDEX entitlements_feature_key_idx ON entitlements (feature_key)`,
    );

    await queryRunner.query(`
      CREATE TABLE user_subscriptions (
        id          uuid        NOT NULL DEFAULT gen_random_uuid(),
        user_id     uuid        NOT NULL,
        plan_id     uuid        NOT NULL,
        status      text        NOT NULL,
        renews_at   timestamptz,
        ends_at     timestamptz,
        store       text        NOT NULL DEFAULT 'web',
        external_id text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT user_subscriptions_pkey PRIMARY KEY (id),
        -- RESTRICT, not CASCADE: a plan with subscribers is retired, never
        -- deleted, and the database is where that is guaranteed rather than
        -- remembered.
        CONSTRAINT user_subscriptions_plan_fk FOREIGN KEY (plan_id)
          REFERENCES plans (id) ON DELETE RESTRICT,
        CONSTRAINT user_subscriptions_status_check CHECK (
          status IN ('trialing', 'active', 'grace', 'past_due', 'cancelled', 'expired')
        ),
        CONSTRAINT user_subscriptions_store_check
          CHECK (store IN ('web', 'apple', 'google', 'admin'))
      )
    `);

    /*
     * One *live* subscription per account per plan.
     *
     * Partial on the entitling statuses rather than unique outright, because an
     * account that subscribes, cancels and comes back has two rows for the same
     * plan and both are real history. What must not exist is two rows granting
     * the same plan at once — that is the state in which a cancellation removes
     * one and leaves the capability, which is the same failure `user_roles`
     * guards against with `NULLS NOT DISTINCT`.
     */
    await queryRunner.query(`
      CREATE UNIQUE INDEX user_subscriptions_live_unique
        ON user_subscriptions (user_id, plan_id)
        WHERE status IN ('trialing', 'active', 'grace')
    `);
    await queryRunner.query(
      `CREATE INDEX user_subscriptions_user_status_idx ON user_subscriptions (user_id, status)`,
    );
    await queryRunner.query(
      `CREATE INDEX user_subscriptions_plan_idx ON user_subscriptions (plan_id)`,
    );

    await queryRunner.query(`
      CREATE TABLE quotas (
        user_id     uuid        NOT NULL,
        feature_key text        NOT NULL,
        used        integer     NOT NULL DEFAULT 0,
        resets_at   timestamptz NOT NULL,
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT quotas_pkey PRIMARY KEY (user_id, feature_key),
        -- Property 5.
        CONSTRAINT quotas_used_check CHECK (used >= 0)
      )
    `);

    // The reset sweep's whole query is `WHERE resets_at <= now()`.
    await queryRunner.query(`CREATE INDEX quotas_resets_at_idx ON quotas (resets_at)`);

    await insertPlanDefaults(queryRunner);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE quotas`);
    await queryRunner.query(`DROP TABLE user_subscriptions`);
    await queryRunner.query(`DROP TABLE entitlements`);
    await queryRunner.query(`DROP TABLE plans`);
  }
}
