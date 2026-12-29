/**
 * `EntitlementResolver` — the PDD §6 pipeline, in one place (`PLAN-2`).
 *
 * PRD §5.3 calls it the universal design rule and PDD §6 writes it out:
 *
 * ```ts
 * async function can(ctx: Ctx, key: FeatureKey): Promise<Decision> {
 *   if (!flags.isOn(key, ctx))                              return deny('flag');
 *   if (!geo.eligible(key, ctx.country, ctx.city))          return deny('geo');
 *   if (!mode.eligible(key, ctx))                           return deny('mode');
 *   const ent = await entitlements.resolve(ctx.userId, key);
 *   if (!ent.granted)                                       return deny('plan', ent.upgradePath);
 *   if (!rbac.allows(ctx.roles, key))                       return deny('role');
 *   if (!(await quotas.consume(ctx.userId, key, ent.limit))) return deny('quota', ent.resetsAt);
 *   return allow(ent);
 * }
 * ```
 *
 * This class is that function and nothing else. Every step is somebody else's
 * service — `FlagsService` (P08), `GeoEligibilityRegistry` (P13),
 * `ModeEligibilityRegistry` (P11), `EntitlementMatrixService`, `RbacService`
 * (P13), `QuotaService` — so what lives here is *the order*, and the order is
 * the contract.
 *
 * ## The order is not an implementation detail
 *
 * It runs cheapest-and-most-absolute first, and each step answers a question
 * the next one would otherwise ask pointlessly:
 *
 * 1. **`flag`** — does this capability exist in this build, for this caller?
 *    Nothing below matters if it does not, and a flag is one Redis `MGET`.
 * 2. **`geo`** — is it available here, and is this caller old enough? A
 *    jurisdictional refusal outranks a plan: selling somebody an upgrade that
 *    a regulator forbids them to use is worse than not showing the button.
 * 3. **`mode`** — has the caller turned the relevant mode on? Before the plan,
 *    because "you have not enabled Date Mode" is not an upselling opportunity.
 * 4. **`plan`** — the first step whose answer a user can change by paying, and
 *    therefore the first that produces an `upgradePath`.
 * 5. **`role`** — a business team member's narrowing. *After* the plan, because
 *    the plan belongs to the business and the role to the person: telling a
 *    Marketing user "your business needs the Ads plan" is more useful than
 *    telling them they lack a permission for a capability nobody has bought.
 * 6. **`quota`** — last, because it is the only step with a *side effect*.
 *    Consuming an allowance for a request some earlier step was going to refuse
 *    would charge people for capabilities they never got.
 *
 * That last point is what the deny-order tests assert: each of the six is made
 * to fail together with every step below it, and the earlier reason must win.
 *
 * ## Peek versus consume
 *
 * `GET /me/can` resolves a dozen keys to decide what a screen renders and must
 * not spend a SuperSwipe doing it, so step 6 takes a mode. `@Requires()`
 * consumes; the batch endpoint peeks. The five steps above are identical in
 * both, which is what makes the client gate and the API guard agree.
 *
 * ## Every failure denies
 *
 * A throw anywhere in the pipeline is a denial, attributed to the step that
 * threw, and logged at `error`. That is uniform and it is the direction the
 * whole module leans: a capability that becomes reachable because a store was
 * briefly unreachable is a security failure, and a capability that becomes
 * unreachable for the same reason is an outage. The two are not equally bad.
 *
 * ## Whose plans (ADR-176, TASK-198b; ADR-177, TASK-217)
 *
 * Steps 4 and 6 read the caller's plans, except for **a key of the holder's
 * audience on a request about a subject**: the subject guard wrote the owner
 * as the `planHolder`, with an audience, and with that audience's switch on,
 * those steps read `(holder, audience)`. A business or an organization is
 * `(owner, 'business')` behind `business_plan_holder`; a group is its Primary
 * Organizer and a network its founder, `'organizer'`, behind
 * `organizer_plan_holder`. The holder's default plan and purchases apply, and
 * the upgrade path is one of its audience's plans. An ownerless subject is
 * refused at `plan`. Steps 1–3 and step 5 stay the caller's: who may act for
 * the business is the scoped `RolesGuard` check, which `RequiresGuard` runs
 * before this pipeline whenever the holder applies. A flag that cannot be read
 * leaves the caller's plans, which is the answer before this change.
 */

import {
  FEATURE_KEY_META,
  allow,
  deny,
  isFeatureKey,
  type Decision,
  type DenyReason,
  type Entitlement,
  type FeatureAudience,
  type FeatureKey,
  type FlagKey,
} from '@jeiger/contracts';
import { Injectable, Logger, Optional } from '@nestjs/common';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { buildFlagContext } from '../../flags/flag-context.js';
import { GeoEligibilityRegistry } from '../geo/geo-eligibility.registry.js';
import { ModeEligibilityRegistry } from '../mode/mode-eligibility.registry.js';
import { EntitlementMatrixService } from '../matrix/entitlement-matrix.service.js';
import { QuotaService, type QuotaOutcome, type QuotaRequest } from '../quota/quota.service.js';
import type { EntitlementContext } from './entitlement-context.js';
import { EntitlementMetrics } from './entitlement-metrics.js';

/** The switch ADR-176 ships behind, default off. */
export const PLAN_HOLDER_FLAG: FlagKey = 'business_plan_holder';

/** ADR-177's, for group and network holders: a flag of its own, so each rolls back alone. */
export const ORGANIZER_PLAN_HOLDER_FLAG: FlagKey = 'organizer_plan_holder';

/** The switch per holder audience. No consumer subject writes a holder, so it has none. */
const PLAN_HOLDER_FLAGS: Readonly<Partial<Record<FeatureAudience, FlagKey>>> = {
  business: PLAN_HOLDER_FLAG,
  organizer: ORGANIZER_PLAN_HOLDER_FLAG,
};

export interface ResolveOptions {
  /**
   * Whether step 6 spends the allowance.
   *
   * `false` for `GET /me/can`, `true` for `@Requires()`. Defaults to `false`,
   * so a caller that forgets gets the harmless behaviour rather than a silent
   * charge.
   */
  readonly consume?: boolean;
}

/** A decision plus what the interceptor needs to undo step 6. */
export interface ResolvedDecision {
  readonly decision: Decision;
  /**
   * Present only when a quota was actually spent, so the interceptor can
   * release it if the handler then throws. Absent for a peek, for an unmetered
   * grant, and for every denial.
   */
  readonly consumed?: QuotaRequest;
}

@Injectable()
export class EntitlementResolver {
  private readonly logger = new Logger(EntitlementResolver.name);

  /**
   * @param metrics PDD §17's deny-reason panel. `@Optional()` with a default, so
   * a caller that constructs this class with six arguments — the two tests that
   * do, and any later one — still gets a working resolver rather than a crash,
   * and so Nest can reach the default at all (a `Meter`-backed provider is
   * optional by the same argument `NotificationMetrics` makes).
   */
  constructor(
    private readonly flags: FlagsService,
    private readonly geo: GeoEligibilityRegistry,
    private readonly modes: ModeEligibilityRegistry,
    private readonly matrix: EntitlementMatrixService,
    private readonly rbac: RbacService,
    private readonly quotas: QuotaService,
    @Optional() private readonly metrics: EntitlementMetrics = new EntitlementMetrics(),
  ) {}

  /** PDD §6's `can()`, for one key. */
  async can(
    context: EntitlementContext,
    featureKey: FeatureKey,
    options: ResolveOptions = {},
  ): Promise<Decision> {
    return (await this.decide(context, featureKey, options)).decision;
  }

  /**
   * `can()`, plus the receipt for a consumed quota.
   *
   * The guard uses this rather than `can` so the interceptor has something to
   * release when the handler it guarded fails.
   *
   * This method is the pipeline's only exit, which is the reason it is a thin
   * wrapper: PDD §17's deny-reason counter has to see *every* decision, and
   * {@link resolve} returns from nine places. Recording at each of them would be
   * nine chances to add a tenth and forget.
   */
  async decide(
    context: EntitlementContext,
    featureKey: FeatureKey,
    options: ResolveOptions = {},
  ): Promise<ResolvedDecision> {
    const resolved = await this.resolve(context, featureKey, options);
    this.metrics.record(featureKey, resolved.decision);
    return resolved;
  }

  /** The pipeline itself. Everything above and below it is bookkeeping. */
  private async resolve(
    context: EntitlementContext,
    featureKey: FeatureKey,
    options: ResolveOptions = {},
  ): Promise<ResolvedDecision> {
    // Step 1 — flag.
    const flagged = await this.step('flag', () =>
      this.flags.allowsFeature(featureKey, buildFlagContext(flagRequestOf(context))),
    );
    if (!flagged) return { decision: deny('flag') };

    // Step 2 — geo (and age; see `geo-eligibility.types.ts`).
    const available = await this.step('geo', async () => {
      const decision = await this.geo.eligible(featureKey, {
        userId: context.userId,
        country: context.country,
        city: context.city,
        ageYears: context.ageYears,
      });
      return decision.eligible;
    });
    if (!available) return { decision: deny('geo') };

    // Step 3 — mode.
    const inMode = await this.step('mode', async () => {
      const decision = await this.modes.eligible(featureKey, {
        userId: context.userId,
        categoryIds: context.categoryIds,
        country: context.country,
        city: context.city,
      });
      return decision.eligible;
    });
    if (!inMode) return { decision: deny('mode') };

    /*
     * Step 4 — plan.
     *
     * An anonymous caller holds no plans and cannot hold one, so it is refused
     * here without a query. `upgradePath` is deliberately absent: pointing a
     * logged-out visitor at a plan invites them to buy something they cannot be
     * subscribed to, and the sign-in prompt is the client's job.
     */
    if (context.userId === undefined || context.audience === undefined) {
      return { decision: deny('plan') };
    }

    let audience: FeatureAudience = context.audience;
    let userId = context.userId;
    // TASK-324 · the listing whose own add-ons are read beside the holder's plans.
    // TASK-326 · or the listing a server-side question about its owner named.
    let listingId: string | undefined = context.listingId;
    const holder = context.planHolder;
    if (holder !== undefined && (await this.usesPlanHolder(context, featureKey))) {
      if (holder.userId === null) return { decision: deny('plan') };
      userId = holder.userId;
      audience = holder.audience;
      listingId = holder.businessId;
    }

    const entitlement = await this.stepOr('plan', undefined, () =>
      this.matrix.resolveKey(userId, audience, featureKey, listingId),
    );
    if (entitlement === undefined || !entitlement.granted) {
      const upgradePath = entitlement?.upgradePath;
      return {
        decision: upgradePath === undefined ? deny('plan') : deny('plan', { upgradePath }),
      };
    }

    // Step 5 — role. Pure and synchronous: `rbacAllows` is a lookup in the
    // catalogue, and a key no permission gates is allowed for everybody.
    if (!this.rbac.allows(context.roles ?? [], featureKey)) return { decision: deny('role') };

    // Step 6 — quota. Only `quota`-kind keys have a period, so a boolean or a
    // standing limit stops here.
    if (entitlement.period === null) {
      return { decision: allow(entitlementOf(entitlement.limit, entitlement.limit, null)) };
    }

    const request: QuotaRequest = {
      userId,
      featureKey,
      limit: entitlement.limit,
      period: entitlement.period,
      region: context.country,
    };

    let outcome: QuotaOutcome;
    try {
      outcome =
        options.consume === true
          ? await this.quotas.consume(request)
          : await this.quotas.peek(request);
    } catch (error) {
      // `QuotaService.consume` fails closed and throws; this is where that
      // becomes the `quota` denial the client renders.
      this.logger.error(`step "quota" could not answer for ${featureKey}: ${messageOf(error)}`);
      return { decision: deny('quota') };
    }

    if (!outcome.allowed) {
      return { decision: deny('quota', { resetsAt: outcome.resetsAt }) };
    }

    const decision = allow(entitlementOf(outcome.limit, outcome.remaining, outcome.resetsAt));
    return options.consume === true && outcome.limit !== null
      ? { decision, consumed: request }
      : { decision };
  }

  /**
   * Several keys at once — `GET /me/can?keys=…`.
   *
   * Sequential rather than `Promise.all`. The steps share a Redis connection
   * and a matrix cache entry, so the first key warms what the rest read; firing
   * twenty in parallel would multiply the cold-cache round trips rather than
   * hide them. It never consumes, whatever the caller asks for — that is not an
   * option this method takes, so a screen cannot spend an allowance by
   * rendering.
   */
  async canAll(
    context: EntitlementContext,
    featureKeys: readonly FeatureKey[],
  ): Promise<Partial<Record<FeatureKey, Decision>>> {
    const decisions: Partial<Record<FeatureKey, Decision>> = {};

    for (const key of featureKeys) {
      if (!isFeatureKey(key)) continue;
      // oxlint-disable-next-line no-await-in-loop
      decisions[key] = await this.can(context, key, { consume: false });
    }
    return decisions;
  }

  /**
   * Whether steps 4 and 6 read the subject's owner for this key (ADR-176).
   *
   * True only for a key whose catalogue audience includes the holder's, on a
   * request whose subject guard wrote a holder, with that audience's switch
   * on. `RequiresGuard` asks it to put the scoped role check before the
   * pipeline. A flag that cannot be read answers false: the caller's plans,
   * which is the behaviour before the flag.
   */
  async usesPlanHolder(context: EntitlementContext, featureKey: FeatureKey): Promise<boolean> {
    const holder = context.planHolder;
    if (holder === undefined) return false;
    const flag = PLAN_HOLDER_FLAGS[holder.audience];
    if (flag === undefined) return false;
    if (!FEATURE_KEY_META[featureKey].audience.includes(holder.audience)) return false;
    return this.stepOr('plan', false, () =>
      this.flags.isOn(flag, buildFlagContext(flagRequestOf(context))),
    );
  }

  /** Release a quota a guarded handler failed to earn. */
  async release(request: QuotaRequest): Promise<void> {
    await this.quotas.release(request);
  }

  /**
   * The plans this account holds right now — the audience default plus every
   * entitling subscription — as the cached matrix answers it (P66).
   *
   * The one narrow read another module needs from step 4: a **plan-scoped
   * config row** (`dating.daily_like_quota`) can only be resolved with a plan
   * id in its `ConfigContext`, and only this module knows which plans an
   * account holds. Exposed here rather than by exporting
   * `EntitlementMatrixService`, so a caller gets the ids and nothing that would
   * let it re-implement the pipeline. An anonymous caller holds none.
   */
  async planIdsOf(context: EntitlementContext): Promise<readonly string[]> {
    if (context.userId === undefined || context.audience === undefined) return [];
    const matrix = await this.matrix.resolve(context.userId, context.audience);
    return matrix.planIds;
  }

  /** Run one boolean step; a throw is a refusal, attributed and logged. */
  private async step(reason: DenyReason, run: () => Promise<boolean>): Promise<boolean> {
    return (await this.stepOr(reason, false, run)) ?? false;
  }

  /**
   * Run one step, substituting `fallback` if it throws.
   *
   * Every caller passes a fallback that *denies*. The uniformity is the point:
   * there is no step of this pipeline where an unreachable store should widen
   * access, and having one function makes that impossible to get wrong in a
   * later edit.
   */
  private async stepOr<T>(reason: DenyReason, fallback: T, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      this.logger.error(
        `step "${reason}" could not answer, so the capability is denied: ${messageOf(error)}`,
      );
      return fallback;
    }
  }
}

/** The `Entitlement` a client renders beside an allowed decision. */
function entitlementOf(
  limit: number | null,
  remaining: number | null,
  resetsAt: string | null,
): Entitlement {
  return { limit, remaining, resetsAt };
}

/**
 * The shape `buildFlagContext` reads.
 *
 * `planId`, `groupIds`, `networkIds` and `businessCategory` are left unset: a
 * flag targeted at one of them is answered by whatever attaches those to the
 * request, and inventing a plan id here from the matrix would make step 1
 * depend on step 4.
 */
function flagRequestOf(context: EntitlementContext) {
  return {
    user: {
      ...(context.userId === undefined ? {} : { id: context.userId }),
      ...(context.audience === undefined ? {} : { userType: context.audience }),
    },
    geo: {
      ...(context.country === undefined ? {} : { country: context.country }),
      ...(context.city === undefined ? {} : { city: context.city }),
    },
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
