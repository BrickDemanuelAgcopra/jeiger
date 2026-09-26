/* oxlint-disable no-await-in-loop -- each `setEntitlements` takes a row lock on
   its plan and writes an `admin_audit` row; three of them concurrently is three
   transactions contending for nothing useful. */
/**
 * A staging entitlement matrix, so Phase 1 is reachable (`PLAN-1`, `PLAN-2`).
 *
 * P41 · TASK-041a · PDD §19 step 1.
 *
 * ## The problem this closes, in one sentence
 *
 * `entitlements` ships **empty** — `plan-defaults.ts` says so and
 * `plan-defaults.test.ts` asserts it — because feature map §29 "names the plans
 * and lists every capability the matrix must cover [and] states no cell, no
 * quota number and no price" (PRD §12 question 33). The consequence, written
 * down in the same file, is that on a fresh database **every gated capability
 * denies with reason `plan`**. In production that is the reversible direction. In
 * staging it means `@Requires` refuses everything and nothing can be
 * demonstrated at all.
 *
 * ## Unlimited, not a guessed number
 *
 * Every cell is granted at its most permissive legal value: `true` for a
 * `boolean` key, `{ limit: null }` for a `limit` key, `{ limit: null, period:
 * 'monthly' }` for a `quota` key — `null` being "unlimited" by
 * `LimitSchema`'s own definition.
 *
 * That is deliberately *not* an attempt at the launch matrix. Picking `3` groups
 * and `10` events a month would be inventing the commercial model in a seed
 * script, where it would then be quietly copied into production by whoever
 * needed a starting point. Unlimited is obviously a fixture, cannot be mistaken
 * for a decision, and makes every Phase-1 flow reachable — which is the
 * acceptance criterion.
 *
 * The **cells themselves are derived from `FEATURE_KEY_META`**, not listed, so a
 * feature key added in a later prompt is granted in staging without anybody
 * editing this file — and so a key whose `kind` changes cannot leave a row of
 * the wrong shape behind.
 *
 * ## Three plans, and why one of them needs a subscription
 *
 * `free` (consumer) and `free_page` (business) are the two audience defaults, so
 * granting the matrix on them covers every consumer and business account with no
 * subscription at all.
 *
 * **`organizer` has no default plan.** `PLAN_CATALOGUE` offers
 * `organizer_starter`, `organizer_standard` and `organizer_pro` and marks none
 * `isDefault`, so `defaultPlanSlug('organizer')` is `undefined` and an organizer
 * account resolves an empty matrix however many rows exist. So the matrix goes on
 * `organizer_starter` and the six organizer accounts are **subscribed** to it,
 * `store: 'admin'` — the value that exists so "a subscription with no provider
 * reference is not an anomaly somebody has to explain during a reconciliation".
 *
 * ## What it deliberately does not write: a price
 *
 * `organizer_starter` stays `draft` and unpriced. `plan-defaults.ts` refuses to
 * seed prices for a stated reason — "an upsert would reset a plan's price,
 * status and eligibility to the catalogue's blanks on the next rolling update —
 * un-selling a product, silently, during a deploy" — and a staging seed inventing
 * `$9/month` would be the first place anybody looked for the real number.
 * `activePlanIds` only consults `status` for the *audience default*, never for a
 * plan somebody is subscribed to, so a draft plan entitles its subscribers
 * exactly as intended. Reported as deferred rather than left silent.
 */

import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  FEATURE_KEYS,
  FEATURE_KEY_META,
  ROLES,
  STAGING_ACCOUNTS,
  type EntitlementValue,
  type FeatureAudience,
  type FeatureKey,
} from '@jeiger/contracts';
import { Repository } from 'typeorm';

import { StagingSeedRegistry } from '../../infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedLedger } from '../../infra/staging-seed/staging-seed.ledger.js';
import type {
  StagingSeedContributor,
  StagingSeedOutcome,
} from '../../infra/staging-seed/staging-seed.types.js';
import { Plan } from './entities/plan.entity.js';
import { UserSubscriptionRow } from './entities/user-subscription.entity.js';
import { PlanService, PlanRejectedError } from './plans/plan.service.js';
import { SEED_ACCOUNT_KIND } from '../identity/staging-seed.contributor.js';

/** Which plan carries the matrix for each audience. */
const MATRIX_PLANS: Readonly<Record<FeatureAudience, string>> = {
  consumer: 'free',
  business: 'free_page',
  organizer: 'organizer_starter',
};

/**
 * TASK-092d · the ledger kind every catalogued plan's id is published under, by
 * slug, so a contributor that prices a plan (the staging fee fixtures) never
 * reads `plans`.
 */
export const SEED_PLAN_KIND = 'plan';

/** The plan the organizer accounts are subscribed to, because that audience has no default. */
const ORGANIZER_PLAN = MATRIX_PLANS.organizer;

@Injectable()
export class EntitlementStagingSeedContributor implements OnModuleInit, StagingSeedContributor {
  private readonly logger = new Logger(EntitlementStagingSeedContributor.name);

  readonly name = 'entitlement';
  readonly order = 60;
  readonly needs = [SEED_ACCOUNT_KIND];

  constructor(
    private readonly registry: StagingSeedRegistry,
    private readonly plans: PlanService,
    @InjectRepository(Plan) private readonly planRows: Repository<Plan>,
    @InjectRepository(UserSubscriptionRow)
    private readonly subscriptions: Repository<UserSubscriptionRow>,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async seed(ledger: StagingSeedLedger): Promise<StagingSeedOutcome> {
    let cells = 0;
    let subscribed = 0;
    const deferred: Record<string, string> = {
      plans:
        'no price and no status change was written — a plan’s price is a commercial decision ' +
        `(see plan-defaults.ts), so ${ORGANIZER_PLAN} stays draft and unpriced; ` +
        'activePlanIds only consults status for an audience default, so its subscribers are ' +
        'entitled regardless',
    };

    for (const [audience, slug] of Object.entries(MATRIX_PLANS) as [FeatureAudience, string][]) {
      const plan = await this.planRows.findOne({ where: { slug } });
      if (plan === null) {
        deferred[`entitlements:${slug}`] =
          `there is no plan with slug "${slug}" — run \`pnpm --filter api db:seed\` first`;
        continue;
      }

      const matrix = cellsFor(audience);
      await this.plans.setEntitlements(plan.id, matrix, null);
      cells += matrix.length;
    }

    subscribed = await this.subscribeOrganizers(ledger);

    for (const plan of await this.planRows.find()) ledger.put(SEED_PLAN_KIND, plan.slug, plan.id);

    this.logger.log(
      `staging seed: ${String(cells)} entitlement cell(s), ${String(subscribed)} organizer subscription(s)`,
    );
    return { written: { entitlements: cells, user_subscriptions: subscribed }, deferred };
  }

  /**
   * Subscribe every organizer-audience account to the organizer plan.
   *
   * `already_subscribed` is expected on a rerun: the partial unique index over
   * the entitling statuses is what makes the second attempt a refusal rather
   * than a duplicate, so catching that one reason is how this stays idempotent
   * without a pre-read that could race.
   */
  private async subscribeOrganizers(ledger: StagingSeedLedger): Promise<number> {
    const plan = await this.planRows.findOne({ where: { slug: ORGANIZER_PLAN } });
    if (plan === null) return 0;

    const organizerScopes = new Set(
      ROLES.filter((role) => role.scope === 'group' || role.scope === 'network').map(
        (role) => role.key as string,
      ),
    );
    const accounts = STAGING_ACCOUNTS.filter(
      (account) => account.role !== null && organizerScopes.has(account.role),
    );

    let written = 0;
    for (const account of accounts) {
      try {
        await this.plans.subscribe(
          {
            userId: ledger.get(SEED_ACCOUNT_KIND, account.key),
            planId: plan.id,
            status: 'active',
            store: 'admin',
          },
          null,
        );
        written += 1;
      } catch (error) {
        if (error instanceof PlanRejectedError && error.reason === 'already_subscribed') continue;
        throw error;
      }
    }

    // Read back rather than trusting the counter: an existing row from a
    // previous run is a subscription that is there, and the report should not
    // say zero because nothing was inserted this time.
    const live = await this.subscriptions.count({ where: { planId: plan.id, status: 'active' } });
    this.logger.log(
      `staging seed: ${String(live)} account(s) hold ${ORGANIZER_PLAN} (${String(written)} added now)`,
    );
    return written;
  }
}

/**
 * Every catalogued capability for one audience, at its most permissive value.
 *
 * Derived from `FEATURE_KEY_META` so the matrix cannot fall behind the
 * catalogue, and filtered by audience so a consumer plan is not handed
 * `api.access` — a cell the resolver would ignore and a reader would have to
 * explain.
 */
function cellsFor(
  audience: FeatureAudience,
): readonly { featureKey: FeatureKey; value: EntitlementValue }[] {
  return FEATURE_KEYS.filter((key) => FEATURE_KEY_META[key].audience.includes(audience)).map(
    (key) => ({ featureKey: key, value: permissiveValueFor(key) }),
  );
}

function permissiveValueFor(key: FeatureKey): EntitlementValue {
  switch (FEATURE_KEY_META[key].kind) {
    case 'boolean':
      return true;
    case 'limit':
      return { limit: null };
    case 'quota':
      // `monthly` because the period has to be *something* and a monthly reset
      // is the least surprising; with `limit: null` it never binds, so the value
      // is not a hidden decision about refill cadence.
      return { limit: null, period: 'monthly' };
  }
}
