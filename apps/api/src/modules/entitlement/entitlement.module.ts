/**
 * `modules/entitlement` — the PDD §6 pipeline (`PLAN-1`, `PLAN-2`).
 *
 * PRD §5.3 calls it the universal design rule:
 *
 * ```
 * feature flag → geo eligibility → category/mode eligibility →
 * subscription entitlement → role permission → quota
 * ```
 *
 * Five of the six steps live in other modules and were built by earlier
 * prompts. What this module owns is **step 4** (`EntitlementMatrixService` over
 * `plans`, `entitlements` and `user_subscriptions`), **step 6**
 * (`QuotaService`), the two registries that let other modules contribute to
 * steps 2 and 3 without anybody importing anybody, and — the point of all of it
 * — `EntitlementResolver`, which runs the six in order.
 *
 * ## What it exports, and what it deliberately does not
 *
 * `EntitlementResolver` and `QuotaService`, plus the two registries. A module
 * asks `can()` and registers a hook; it cannot reach a plan row, a subscription
 * or the matrix service, because a module that could see *which plan* somebody
 * holds would end up branching on a plan name — which is the thing CLAUDE.md's
 * absolute prohibitions and PRD §5.3 both forbid in the same words.
 *
 * `@Global()`, for the reason `ConfigModule` and `FlagsModule` are: every
 * module from P15 onward carries `@Requires()` on its mutating endpoints, and
 * the alternative is every one of them importing this.
 *
 * ## `forRoot({ processors })` is the split between two deployables
 *
 * The arrangement `IdentityModule` and `NotificationModule` use, for the same
 * reason (PDD §16):
 *
 *  - `AppModule` imports it with `processors: false` — the resolver, the guard,
 *    the endpoints and the builder, where nothing drains a queue;
 *  - `ApiWorkerModule` imports it with `processors: true` — the same graph plus
 *    `QuotaProcessor`, the `BullModule.registerQueue` that makes it run, and
 *    `QuotaScheduler`, which registers the two cron patterns.
 *
 * That `registerQueue` is load-bearing and easy to miss: `BullModule.forRootAsync`
 * registers only the shared configuration, while `registerQueue` pulls in the
 * explorer that discovers `@Processor()` classes and constructs a BullMQ
 * `Worker` for each. Without it the processor is an ordinary provider, every job
 * stays `waiting` forever, and nothing says so.
 *
 * **Neither job is on the correctness path**, which is worth knowing before
 * reasoning about a worker outage: a quota counter's Redis key embeds its
 * period start, so allowances refill whether or not the worker ever runs. What
 * stops is the durable `quotas` table the admin console reads.
 *
 * ## Ordering in the composition root
 *
 * It stays first among the domain modules, as it was when it held only the two
 * registries, because `ConfigModule` and `ProfileModule` each register a hook
 * into it at boot. It now depends on `ConfigModule` in turn — `ConfigStore` for
 * the TTL and the quota schedules, `AuditService` for the builder's audit rows,
 * `RbacService` for step 5 — and takes all three through `@Global()` rather
 * than an explicit import, which is what keeps the cycle from being a real one.
 */

import { BullModule } from '@nestjs/bullmq';
import { Global, Module, type DynamicModule, type Provider } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { EligibilityRegistriesModule } from './eligibility-registries.module.js';
import { EntitlementInterceptor } from './can/entitlement.interceptor.js';
import { EarlyAccessContributor } from './can/early-access.contributor.js';
import { EntitlementResolver } from './can/entitlement-resolver.service.js';
import { EntitlementMetrics } from './can/entitlement-metrics.js';
import { MeCanController } from './can/me-can.controller.js';
import { RequiresGuard } from './can/requires.guard.js';
import { PlanEntitlementRow } from './entities/plan-entitlement.entity.js';
import { Plan } from './entities/plan.entity.js';
import { PlanPriceRow, PriceTestRow } from './entities/price-book.entity.js';
import { QuotaRowEntity } from './entities/quota.entity.js';
import { UserSubscriptionRow } from './entities/user-subscription.entity.js';
import { EntitlementMatrixService } from './matrix/entitlement-matrix.service.js';
import { SubscriptionChangedListener } from './matrix/subscription-changed.listener.js';
import { AdminPlansController } from './plans/admin-plans.controller.js';
import { PlansController } from './plans/plans.controller.js';
import { PlanService } from './plans/plan.service.js';
import { PLAN_PRICING } from './subscriptions/plan-pricing.port.js';
import { PLAN_IN_FORCE } from './subscriptions/plan-in-force.port.js';
import { PlanInForceService } from './subscriptions/plan-in-force.service.js';
import { PlanPricingService } from './subscriptions/plan-pricing.service.js';
import { AdminPriceBookController } from './pricing/admin-price-book.controller.js';
import { PriceBookService } from './pricing/price-book.service.js';
import { SUBSCRIPTION_WRITER } from './subscriptions/subscription-writer.port.js';
import { SubscriptionWriterService } from './subscriptions/subscription-writer.service.js';
import { EntitlementSupportContributor } from './support/entitlement-support.contributor.js';
import { QuotaProcessor } from './quota/quota.processor.js';
import { QuotaScheduler } from './quota/quota.scheduler.js';
import { QuotaService } from './quota/quota.service.js';
import { EntitlementStagingSeedContributor } from './staging-seed.contributor.js';

/** The queue this module drains, and therefore what `api-worker` registers. */
export const ENTITLEMENT_QUEUE_NAMES = ['quota'] as const;

/** The classes only the worker instantiates. */
const PROCESSORS: Provider[] = [QuotaProcessor, QuotaScheduler];

export interface EntitlementModuleOptions {
  /**
   * Whether this process *drains* the quota queue, or only enqueues onto it.
   *
   * True in `api-worker`; false in `api-core`, which must not hold a BullMQ
   * worker open — and must not register the two schedules for work it does not
   * drain.
   */
  readonly processors: boolean;
}

@Global()
@Module({})
export class EntitlementModule {
  static forRoot(options: EntitlementModuleOptions): DynamicModule {
    return {
      module: EntitlementModule,
      imports: [
        // The registries other modules contribute hooks to. A module of their
        // own so `ConfigModule` — which registers the `AUTH-7` eligibility hook
        // and is loaded by `notification-worker` for `ConfigStore` alone — can
        // import them without importing this dynamic module; see that file.
        EligibilityRegistriesModule,
        TypeOrmModule.forFeature([
          Plan,
          PlanEntitlementRow,
          UserSubscriptionRow,
          QuotaRowEntity,
          // TASK-092c · the price book.
          PlanPriceRow,
          PriceTestRow,
        ]),
        // See the header: this is what registers BullModule's explorer, and the
        // explorer is what turns a `@Processor()` provider into a running worker.
        ...(options.processors
          ? [BullModule.registerQueue(...ENTITLEMENT_QUEUE_NAMES.map((name) => ({ name })))]
          : []),
      ],
      controllers: [
        MeCanController,
        PlansController,
        AdminPlansController,
        AdminPriceBookController,
      ],
      providers: [
        EntitlementMatrixService,
        SubscriptionChangedListener,
        QuotaService,
        EntitlementResolver,
        // PDD §17's deny-reason counter (P40). A provider rather than something
        // `EntitlementResolver` news up, so a test can supply a fake meter
        // through the container; the resolver's parameter is `@Optional()` so
        // the two tests that construct it by hand keep working.
        EntitlementMetrics,
        // Registered as providers, not only referenced by the decorator: Nest
        // constructs a `UseGuards`/`UseInterceptors` class from the container,
        // so both need their dependencies resolvable from this module.
        RequiresGuard,
        EntitlementInterceptor,
        PlanService,
        /*
         * P26 · `PLAN-3`. The write half of `user_subscriptions` that
         * `modules/commerce` reaches through `SUBSCRIPTION_WRITER` — a port,
         * because the table belongs to this module and the Stripe lifecycle
         * belongs to that one. Deliberately not part of `PlanService`: that
         * service audits every write, and a renewal arriving from a provider
         * has no actor and is not an administrator's decision.
         */
        SubscriptionWriterService,
        { provide: SUBSCRIPTION_WRITER, useExisting: SubscriptionWriterService },
        // The read half: what a plan costs, resolved through geo pricing and any
        // intro offer, so `commerce` cannot get that precedence wrong.
        PlanPricingService,
        { provide: PLAN_PRICING, useExisting: PlanPricingService },
        // TASK-092c · `MON-3`: the price book's console writes and reads.
        PriceBookService,
        // P92a · `MON-5`: the one plan a ledger row is attributed to.
        PlanInForceService,
        { provide: PLAN_IN_FORCE, useExisting: PlanInForceService },
        // TASK-092g · the `earlyAccess` flag targeting dimension's answer.
        EarlyAccessContributor,
        /*
         * P25 · feature map §38. Two of the support console's nine panels —
         * "subscription status" and "entitlement status" — answered by the
         * module that owns both, through `SupportConsoleRegistry`.
         */
        EntitlementSupportContributor,
        /*
         * P41 · TASK-041a. `entitlements` ships empty, so on a fresh database every
         * gated capability denies with reason `plan` — correct in production and
         * unusable in staging. A `StagingSeedRegistry` contributor rather than a
         * line in `plan-defaults.ts`, because a matrix cell in production is an
         * administrator decision and a deploy must never restate one.
         */
        EntitlementStagingSeedContributor,
        ...(options.processors ? PROCESSORS : []),
      ],
      exports: [
        EligibilityRegistriesModule,
        EntitlementResolver,
        QuotaService,
        // The guard and the interceptor are exported because `@Requires()` puts
        // them on controllers in *other* modules, and Nest resolves a guard
        // class from the module that declares the controller.
        RequiresGuard,
        EntitlementInterceptor,
        // P26. The one seam `modules/commerce` uses to project a Stripe or
        // store subscription into `user_subscriptions`; see its port.
        SUBSCRIPTION_WRITER,
        PLAN_PRICING,
        PLAN_IN_FORCE,
      ],
    };
  }
}
