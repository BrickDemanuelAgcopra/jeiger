/**
 * The composition root.
 *
 * Only cross-cutting concerns live here. The 28 PDD §4 domain modules are
 * scaffolded under `src/modules/` and each is imported by its own prompt; they
 * communicate through service interfaces or domain events on Redis Streams and
 * never import one another's repositories (CLAUDE.md, Backend).
 *
 * `InfraModule` comes before `HealthModule` because the readiness probe checks
 * the store indicators the infra modules provide, and it is the only import
 * here that reaches outside the process. It registers the global
 * `IdempotencyInterceptor` as well — the mutating-request protection has to be
 * in place before any controller that charges a card exists, not after.
 *
 * `EntitlementModule` (PDD §4 `entitlement`, §6) comes first among the domain
 * modules and holds only registries until P14: `GeoEligibilityRegistry` for
 * PDD §6 step 2 and `ModeEligibilityRegistry` for step 3. It is listed before
 * `ConfigModule` and `ProfileModule` because both of them register a hook into
 * it at boot, and a composition root that reads in dependency order is one
 * fewer thing to reason about during an incident.
 *
 * `ConfigModule` (PDD §4 `config`) comes after `InfraModule` because it takes a
 * repository and a Redis connection from it, and before every other domain
 * module because they read their product rules through its `ConfigStore` —
 * `@Global()`, so none of them has to import it. As of P13 it also carries the
 * RBAC engine (`CFG-2`) and the eligibility rules (`AUTH-7`), which is why
 * `IdentityModule` below it can build `Principal.roles` and why every
 * `@AdminOnly()` route is now gated by something real. `FlagsModule` (PDD §4 `flags`)
 * follows it for the same two reasons one layer up: it writes `admin_audit`
 * through `ConfigModule`'s `AuditService`, and every gated action reads it as
 * step 1 of the PDD §6 pipeline. `NotificationModule` (PDD §4 `notification`,
 * §12) follows both: it reads its rules through `ConfigStore`, audits template
 * edits through `AuditService`, and is `@Global()` because every module from
 * P10 onward announces something through it.
 *
 * `NotificationModule` is imported with `processors: false`. `api-core`
 * *triggers* notifications — one enqueue, inside the request that caused them —
 * and PDD §16 makes `notification-worker` the deployable that delivers them, so
 * an API replica has no reason to hold an SMTP pool and five BullMQ workers
 * open. `notification-worker.module.ts` is the other half.
 *
 * `IdentityModule` (PDD §4 `identity`, §15) depends on all three above it:
 * product rules through `ConfigStore`, the Account templates through
 * `NotificationsService`. It is `@Global()` in turn because the `JwtAuthGuard`
 * registered below runs on every request and has to resolve `IdentityService`
 * from this composition root — which is also why the guard is no longer a
 * placeholder as of P10.
 *
 * It is imported with `processors: false`, for the same reason
 * `NotificationModule` is. `api-core` *enqueues* the `AUTH-6` erasure and export
 * jobs — one `add()` inside the request that caused them — and PDD §16 makes
 * `api-worker` the deployable that runs them, so an API replica holds neither
 * BullMQ worker and does not register the nightly schedule for work it would
 * not drain. `api-worker.module.ts` is the other half.
 *
 * `BusinessModule` (PDD §4 `business`) is opened by P13 with one slice: feature
 * map §38's business team, which is a `user_roles` surface rather than a
 * business one. P19 fills it in. It injects `RbacService` from `ConfigModule`
 * and holds no table of its own.
 *
 * `ProfileModule` (PDD §4 `profile`) is the unified profile of `PROF-1`, the
 * dating extension of `PROF-2`, and `PROF-5`'s privacy and badges. **P18 moved
 * it to the end of this list**, after content, taxonomy and geo: it reaches all
 * three through an exported interface or port — `MEDIA_LOOKUP`,
 * `CatalogService`, `LocationService` — and `ProfileMediaOwnerContributor`
 * registers into `MediaOwnerRegistry` at init, which `modules/content` gave up
 * claiming in the same prompt. It still comes after `IdentityModule` for P11's
 * reason: `Principal.phoneVerified` is the Date Mode precondition, and this
 * module reads `users` never.
 *
 * It is also what finally writes `request.ageYears` — see `ProfileAgeGuard`
 * below — so PDD §6 step 2 can enforce an age band, which until P18 denied
 * everybody because an unknown age fails closed.
 *
 * `GeoModule` (PDD §4 `geo`) is what finally writes `request.geo`, which
 * `buildEntitlementContext` and `buildFlagContext` have read since P08 and which
 * nothing populated until now — so `ctx.country` was always `undefined` and every
 * country-scoped flag target and eligibility rule resolved against an unlocatable
 * caller. It registers `GeoContextMiddleware` on every route but the probes, and
 * contributes a second hook to `GeoEligibilityRegistry` (PDD §6 step 2) for
 * `geo_feature_rules`. It is imported with `processors: false`: `api-core`
 * *enqueues* the GeoNames import and `api-worker` runs it (PDD §16).
 *
 * `TaxonomyModule` (PDD §4 `taxonomy`) is the vocabulary every module from P19
 * onward files something under, and it contributes the *second* hook to
 * `ModeEligibilityRegistry` (PDD §6 step 3) — `TAX-4`'s per-category feature
 * eligibility, which is the other example PDD §6 gives for that step. Both it
 * and `ProfileModule` register into that registry; P18 put `ProfileModule`
 * last for the dependency reason above, so the two are no longer listed in
 * pipeline order. It ships with
 * `category_feature_eligibility` empty, so nothing it adds changes a single
 * `can()` answer until an administrator writes a rule.
 *
 * All four global guards are registered here rather than in `main.ts` because
 * they have dependencies (`Reflector`, the throttler storage, `CaptchaService`,
 * `ProfileAgeService`)
 * and so must come from the container. Order matters: Nest runs `APP_GUARD`
 * providers in declaration order, so the rate limiter answers before the
 * authenticator — an unauthenticated flood is rejected without the cost of a
 * token verification, and a 429 does not become a 401 that tells an attacker
 * nothing — and the authenticator answers before the CAPTCHA check, so an
 * unauthenticated request to a protected route costs a 401 rather than a round
 * trip to Cloudflare.
 */

import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ServiceTokenGuard } from './common/guards/service-token.guard.js';
import { ThrottlerGuard } from '@nestjs/throttler';

import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { EnvModule } from './env/env.module.js';
import { HealthModule } from './health/health.module.js';
import { InfraModule } from './infra/infra.module.js';
import { LoggingModule } from './logging/logging.module.js';
import { TelemetryModule } from './telemetry/telemetry.module.js';
import { BusinessModule } from './modules/business/business.module.js';
import { ConfigModule } from './modules/config/config.module.js';
import { ContentModule } from './modules/content/content.module.js';
import { EntitlementModule } from './modules/entitlement/entitlement.module.js';
import { FlagsModule } from './modules/flags/flags.module.js';
import { GeoModule } from './modules/geo/geo.module.js';
import { CaptchaGuard } from './modules/identity/captcha/captcha.guard.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { NotificationModule } from './modules/notification/notification.module.js';
import { ProfileAgeGuard } from './modules/profile/age/profile-age.guard.js';
import { ProfileModule } from './modules/profile/profile.module.js';
import { AnalyticsModule } from './modules/analytics/analytics.module.js';
import { EventModule } from './modules/event/event.module.js';
import { BroadcastModule } from './modules/notification/broadcasts/broadcast.module.js';
import { CampaignModule } from './modules/notification/campaigns/campaign.module.js';
import { GroupModule } from './modules/group/group.module.js';
import { CmsModule } from './modules/cms/cms.module.js';
import { PartnersModule } from './modules/monetization/partners/partners.module.js';
import { AffiliatesModule } from './modules/monetization/affiliates/affiliates.module.js';
import { BrandsModule } from './modules/monetization/brands/brands.module.js';
import { SdkModule } from './modules/monetization/sdk/sdk.module.js';
import { BrandOperatorsModule } from './modules/monetization/brands/brand-operators.module.js';
import { DataLicensingModule } from './modules/monetization/data-licensing/data-licensing.module.js';
import { PublicApiModule } from './modules/monetization/public-api/public-api.module.js';
import { IntegrationsAdminModule } from './modules/config/integrations/integrations-admin.module.js';
import { OutboundWebhooksModule } from './modules/notification/webhooks/outbound-webhooks.module.js';
import { FeedModule } from './modules/feed/feed.module.js';
import { SearchModule } from './modules/search/search.module.js';
import { SocialModule } from './modules/social/social.module.js';
import { AiModule } from './modules/ai/ai.module.js';
import { ReceptionistModule } from './modules/ai/receptionist/receptionist.module.js';
import { AdsModule } from './modules/ads/ads.module.js';
import { ServicesModule } from './modules/services/services.module.js';
import { CommerceModule } from './modules/commerce/commerce.module.js';
import { MonetizationModule } from './modules/monetization/monetization.module.js';
import { TrustModule } from './modules/trust/trust.module.js';
import { CostShareModule } from './modules/costshare/costshare.module.js';
import { RestaurantModule } from './modules/restaurant/restaurant.module.js';
import { TournamentModule } from './modules/tournament/tournament.module.js';
import { GameModule } from './modules/game/game.module.js';
import { RsvpModule } from './modules/rsvp/rsvp.module.js';
import { DatingModule } from './modules/dating/dating.module.js';
import { TaxonomyModule } from './modules/taxonomy/taxonomy.module.js';
import { ThrottlingModule } from './security/throttling.module.js';

@Module({
  imports: [
    EnvModule,
    LoggingModule,
    // P40 · PDD §17. Next to `LoggingModule` because it is the same kind of
    // thing: a cross-cutting concern that observes every request and is
    // configured nowhere else. It registers the `APP_INTERCEPTOR` behind
    // PDD §17's "RPS per module", which needs `ModulesContainer` and so has to
    // come from the container rather than from `bootstrap.ts`.
    TelemetryModule,
    ThrottlingModule,
    InfraModule,
    EntitlementModule.forRoot({ processors: false }),
    ConfigModule,
    FlagsModule,
    NotificationModule.forRoot({ processors: false }),
    IdentityModule.forRoot({ processors: false }),
    TaxonomyModule,
    GeoModule.forRoot({ processors: false }),
    // `processors: false`: `api-core` accepts a video and enqueues it. Only
    // `api-worker` ships ffmpeg and drains the queue.
    ContentModule.forRoot({ processors: false }),
    // After all three, because P18 reaches every one of them through an
    // exported interface or port — `CatalogService`, `LocationService`,
    // `MEDIA_LOOKUP` — and because `ProfileMediaOwnerContributor` registers
    // into `MediaOwnerRegistry` in its own `onModuleInit`.
    ProfileModule,
    // `processors: false`: `api-core` enqueues the debounced counter roll-up
    // and `api-worker` drains it. Two processes draining the same queue would
    // be two workers rolling up the same partition for no gain.
    BusinessModule.forRoot({ processors: false }),
    /*
     * `AnalyticsModule` (PDD §4 `analytics`) is opened by P21 with one slice —
     * `AnalyticsEventsService.record()` and the Cassandra `analytics_events`
     * table PDD §5.1 names. `SRCH-5` needs search analytics and a `search`
     * module writing another module's table is what CLAUDE.md forbids; P89
     * builds the ingestion API, the rollups and the dashboards over it.
     * `@Global()`, so it is here rather than imported by its one consumer.
     *
     * `SearchModule` (PDD §4 `search`, §11) is imported with
     * `indexer: false` — `api-core` serves `/search` and `/admin/search` and
     * maintains nothing. The CDC consumers and the reindex live in the
     * `indexer` deployable (`indexer.module.ts`), because `@OnDomainEvent`
     * handlers are discovered from the container: an API replica carrying one
     * would join the consumer group and start indexing, which is exactly what
     * the separate image exists to prevent.
     *
     * Both come after `BusinessModule`, which registers the two document
     * sources into the registry `SearchModule` owns.
     */
    AnalyticsModule,
    SearchModule.forRoot({ indexer: false }),
    /*
     * P23 · `HOME-*`. Both come after `BusinessModule`, and the dependency is
     * real rather than cosmetic: `FeedModule` injects `PRODUCT_FEED` and
     * `EventModule` injects `ProductService` and `VenueService`, all three
     * exported from it (`@Global()` since P23, for the reason its header
     * records — a second `forRoot()` would instantiate a second copy of that
     * graph, processors and registry contributors included).
     *
     * `FeedModule` has no entity, no store and no migration: the masonry owns a
     * ranking, not a table. `EventModule` opens `modules/event` with one slice,
     * `event_drafts`, because PDD §7 step 5's pre-fill is an event-domain row
     * and a feed module owning it is what the module rule forbids. P43 takes
     * the rest.
     */
    FeedModule,
    /*
     * P90 · `CMS-1`. After `FeedModule`, whose exported `FeedSectionRegistry`
     * it registers the home page's bands into, and after `ContentModule`,
     * whose `MediaOwnerRegistry` takes its `cms` media owner.
     */
    CmsModule,
    EventModule,
    /*
     * P91 · `INT-1`, `MON-3`. The public API: its gateway reads the business,
     * event and services modules' narrow ports (`BUSINESS_PUBLIC_API`,
     * `PUBLIC_EVENTS`, `BUSINESS_LEADS`) and prices overage through the fee
     * engine; it imports `ServicesModule` itself, a static module.
     */
    PublicApiModule,
    /*
     * P106a · `MON-3`. The Certified Partner Program's routes and the
     * `CERTIFIED_BUSINESSES` port the badge service asks. Imports
     * `ServicesModule` itself (`BUSINESS_LEADS`), a static module.
     */
    PartnersModule,
    /*
     * P106c · `MON-4`. The partner registry, affiliate links, clicks and the
     * conversions' reads. The `gift.updated` listener runs in `api-worker`.
     */
    AffiliatesModule,
    /*
     * P107a · `MON-4`. White-label brands: the registry, domains, theme and
     * feature set, `GET /brand`, and `BrandContextMiddleware`, which runs every
     * request but the probes inside its brand's ambient scope (ADR-011).
     */
    BrandsModule,
    // TASK-107i · who a brand's rev-share is paid to, for `commerce` (ADR-171).
    BrandOperatorsModule,
    /*
     * TASK-107c · `MON-4`. SDK licensing: the licence manager, the licensee's
     * keys and usage, and the engine routes behind `SdkKeyGuard`. The licensee
     * partner comes from `AffiliatesModule`'s `SDK_LICENSEES` (ADR-172).
     */
    SdkModule,
    /*
     * P106d · `MON-3`. The dataset catalogue, licences, consent and releases;
     * the registry `content` contributes its review source to.
     */
    DataLicensingModule,
    /*
     * P91c · `INT-1`. The provider registry's console (`/admin/integrations`)
     * and outbound webhooks' routes. The registry itself comes with
     * `ConfigModule`; the webhook deliveries run in `api-worker`.
     */
    IntegrationsAdminModule,
    OutboundWebhooksModule,
    /*
     * P42 · `GRP-1`..`GRP-3`. After `SearchModule` and `ContentModule`, whose
     * registries it claims two entries in, and after `ProfileModule`, whose
     * `PROFILE_NAMES` port it injects. Before `TrustModule`, which is where
     * `POLICY_SCAN` and the moderation board come from — both injected
     * `@Optional()`, so the order is a preference rather than a requirement and
     * the `indexer` root can leave `TrustModule` out entirely.
     */
    GroupModule,
    /*
     * P24 · `SOC-1`, `INB-1`. Last among the domain modules, and the position
     * is load-bearing in one direction: it registers into three registries that
     * have to exist first — `ViewerRelationRegistry` (`ProfileModule`),
     * `MediaOwnerRegistry` (`ContentModule`) and `DataRightsRegistry`
     * (`InfraModule`) — and it injects `MESSAGING_POLICY` and
     * `PEOPLE_DISCOVERY`, two ports `ProfileModule` gained in this prompt. It
     * is `@Global()` in turn, because `SOCIAL_GRAPH` is the seam feature map
     * §19's "block hides both directions everywhere" needs four future modules
     * to be able to reach without importing this one.
     *
     * `processors: false`: `api-core` never drains the retention queue and does
     * not register its schedule — a schedule registered by twenty API replicas
     * for work none of them drains is a queue that fills up silently.
     * `gateways: true`: this is the deployable with an HTTP server, so it is
     * the one that serves PDD §14's `/ws/chat` and `/ws/notifications`.
     */
    SocialModule.forRoot({ processors: false, gateways: true }),
    /*
     * P25 · `TS-1`, `TS-2`. After `SocialModule` and last among the domain
     * modules, and the position is load-bearing in both directions.
     *
     * It **injects** `SUPPORT_CONVERSATIONS`, which `SocialModule` binds — the
     * restricted conversation viewer of feature map §38, answered by the module
     * that owns `conversations` and `messages`. A process without
     * `SocialModule` fails to resolve it at boot, loudly, which is the right
     * failure: a support console with a silently missing viewer is worse than
     * one that will not start.
     *
     * It **provides** four seams that earlier modules reach without importing
     * it, all `@Global()`: `RESTRICTIONS` (which `MessageService` asks before
     * every send), `POLICY_SCAN`, `ModerationQueueRegistry` (which
     * `BusinessModule` registers §8's submission queue into) and
     * `SupportConsoleRegistry` (which `IdentityModule` and `EntitlementModule`
     * register eight panels into). Injection is not order-dependent for a
     * `@Global()` provider — `BusinessModule` has registered into
     * `SearchModule`'s registry the same way since P21 — so the ordering here
     * is for a reader rather than for the container.
     *
     * No `forRoot()`, because there is no background work to split between
     * `api-core` and `api-worker`: restriction expiry is a predicate in the
     * read query and an appeal window is measured against `resolved_at`.
     */
    TrustModule,
    /*
     * P44 · `EVT-4`, `RST-4`, `INB-1`. After the three modules whose `@Global()`
     * ports it injects — `EVENT_BOOKINGS` (`EventModule`), `BUSINESS_THREADS`
     * (`SocialModule`) and `VenueService` (`BusinessModule`) — which is for a
     * reader rather than the container, as `TrustModule`'s note says. Here for
     * its routes and for `VenueBookingTriggerListener`, the `event.sent` /
     * `event.confirmed` consumer PDD §8.5 hangs the venue request on.
     */
    RestaurantModule,
    /*
     * TASK-244b · `TRN-1`–`TRN-4`. Tournaments: its own tables, and only `@Global()`
     * ports (`PROFILE_NAMES`, `EntitlementResolver`, `FlagsService`, `ConfigStore`).
     */
    TournamentModule,
    /*
     * P45 · `CS-1`..`CS-3`, `CS-7`, `EVT-7`. After `EventModule` (whose
     * `EVENT_NEGOTIATION` port it injects) and `RestaurantModule` (whose
     * `event.sent` / `event.confirmed` consumers it is the first to feed).
     * `processors: false`: `api-core` schedules the invitation expiry at send
     * and `api-worker` drains it.
     */
    CostShareModule.forRoot({ processors: false }),
    /*
     * P48 · `RSVP-1`. After `EventModule` (whose `EVENT_RSVPS` port and
     * `EventAttendanceRegistry` it uses) and `ProfileModule` (`PROFILE_NAMES`,
     * `PROFILE_ATTRIBUTES`, `ProfileStatRegistry`). `processors: false`: reminders
     * are scheduled here and drained by `api-worker`.
     */
    RsvpModule.forRoot({ processors: false }),
    /*
     * P88a · `NOT-1`. Organizer broadcasts' routes. After `GroupModule` and
     * `RsvpModule`, whose contributors register the `group` and `event`
     * audiences into `NotificationModule`'s registry; the fan-out runs in
     * `api-worker`.
     */
    BroadcastModule,
    // P90d · platform email/push campaigns (the admin routes).
    CampaignModule,
    /*
     * P65 · `DATE-2`. After `ProfileModule` (`DATING_PROFILES`,
     * `ProfileFieldService`), `SocialModule` (`SOCIAL_GRAPH`) and
     * `SearchModule` (`PEOPLE_INDEX`), all of which it injects as ports; it
     * imports none of them. The `people` document source is
     * `DatingIndexModule`, which only the indexer imports.
     */
    DatingModule,
    /*
     * P58 · `RPS-3`, `RPS-5`, `RPS-6`. `api-core` schedules the cycle deadlines
     * and serves the players' commit/reveal routes; `api-worker` drains them.
     */
    GameModule.forRoot({ processors: false }),
    /*
     * P26 · `PAY-1`, `PLAN-3`, `MON-1`. Two modules, and the order is the
     * dependency: `MonetizationModule` provides `FEE_ENGINE`, which every
     * charge `CommerceModule` records resolves its fee through.
     *
     * Both are `@Global()` and both export only ports — `FEE_ENGINE`, `LEDGER`,
     * `STRIPE_GATEWAY` — because eight later prompts charge somebody and not
     * one of them may read `fee_schedule` or `transactions`. `CommerceModule`
     * in turn injects `RESTRICTIONS` (`trust`, for `TS-2`'s frozen payments)
     * and the two ports P26 added to `EntitlementModule`: `SUBSCRIPTION_WRITER`
     * for the `user_subscriptions` projection and `PLAN_PRICING` for what a
     * plan costs. Injection is not order-dependent for a `@Global()` provider,
     * so this position is for a reader rather than for the container.
     */
    MonetizationModule,
    /*
     * `processors: false`: `api-core` enqueues a dunning retry and an invoice
     * archive and drains neither. A payment retry running on a web replica in
     * the middle of serving requests is exactly what PDD §16's split exists to
     * prevent.
     */
    CommerceModule.forRoot({ processors: false }),
    /*
     * P79 · `ADS-1`, `ADS-2`. After commerce, whose `AD_BILLING` it bills
     * through and whose `FEE_ENGINE` floors its bids. `@Global()` for
     * `SPONSORED_UNITS`, which the masonry and search inject `@Optional()`.
     * `processors: false`: `api-core` serves units and counts clicks; the
     * flush and the daily billing run are `api-worker`'s.
     */
    AdsModule.forRoot({ processors: false }),
    /*
     * P80 · `SVC-1`. After business (`SERVICE_PROVIDERS`), social
     * (`BUSINESS_THREADS`), content (`MEDIA_LOOKUP`, `MediaOwnerRegistry`) and
     * entitlement (`can('raq')`), every one `@Global()`. No queue and no
     * `forRoot()`: expiry is settled on every touch and the metrics are
     * recomputed on every read.
     */
    ServicesModule,
    /*
     * P27 · `AI-1`. `@Global()` and exporting one port, `AI_ENGINE`, because
     * four later prompts in four different modules call a model — P83's
     * semantic search, P84's generation, P85's detectors, P99's receptionist —
     * and none of them may touch a vendor SDK, `ai_prompts` or the usage
     * aggregate.
     *
     * Nothing calls it yet, and a fresh deployment refuses every call before a
     * provider is reached: `ai_prompts` ships empty and `ai.providers`,
     * `ai.models` and `ai.model_pricing` have no catalogued default. That is
     * what makes `ai.enabled` defaulting to true safe rather than reckless.
     *
     * No `forRoot()`: there is no background work to split, because cost is
     * accumulated by the call that incurred it.
     */
    AiModule,
    /*
     * P99a · `AIP-1`. The AI receptionist: a business's settings and number,
     * its call log, and the voice webhooks a telephony provider calls. After
     * `AiModule`, whose `@Global()` `ReceptionistSkillRegistry` it reads.
     */
    ReceptionistModule,
    HealthModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    // After `JwtAuthGuard`, because it needs `request.user`, and before
    // anything gated, because `RequiresGuard` is attached per route and Nest
    // runs global guards first. It writes `request.ageYears` and never refuses
    // — an age it cannot establish is left absent, which PDD §6 step 2 already
    // treats as a denial for a rule that states an age band.
    { provide: APP_GUARD, useClass: ProfileAgeGuard },
    { provide: APP_GUARD, useClass: CaptchaGuard },
    /*
     * P58. Last, because it only has an opinion about routes carrying
     * `@ServiceToken()` and returns true for every other request — and because
     * a service route is `@Public()`, so `JwtAuthGuard` has already waved it
     * through and this is what actually closes the door.
     */
    { provide: APP_GUARD, useClass: ServiceTokenGuard },
  ],
})
export class AppModule {}
