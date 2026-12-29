/**
 * `modules/ads` — campaigns, promotions, placements, the auction, pacing,
 * invalid clicks, attribution, reporting and billing (P79 · `ADS-1`,
 * `ADS-2`; PDD §4 `ads`, §13 "Ad auction"; feature map §26, §39; ADR-087).
 *
 * `@Global()` for one export, **`SPONSORED_UNITS`**: the masonry (`modules/feed`)
 * and search (`modules/search`) inject it `@Optional()` and ask it for their
 * sponsored cards, as `GET /ads/serve` does for every other placement. One
 * decision service, so the ad-free perk, the flag, the inventory, frequency,
 * pacing and the auction are applied by one rule on every surface.
 *
 * ## What it injects, and from where
 *
 * | Collaborator | For | From |
 * | --- | --- | --- |
 * | `AD_BILLING` | invoices, promotions, refunds | `@Global()` `CommerceModule` |
 * | `FEE_ENGINE` | the `ad_cpc`/`ad_cpm` floor and ceiling | `@Global()` `MonetizationModule` |
 * | `BusinessService`, `HoursService`, `ProductService` | ownership, liveness, a business's country and zone | `@Global()` `BusinessModule` |
 * | `EVENT_BOOKINGS` | an event's venue and status | `@Global()` `EventModule` |
 * | `MEDIA_LOOKUP`, `MEDIA_CARDS` | a creative's image: ownership, then approval | `@Global()` `ContentModule` |
 * | `PROFILE_ATTRIBUTES` | a viewer's public interests | `@Global()` `ProfileModule` |
 * | `EntitlementResolver`, `FlagsService`, `RbacService`, `ConfigStore`, `AuditService` | `ads.free`, the `ads` flag, membership, rules, audit | `@Global()` |
 * | `LocationService` | a page's place and its ancestors | `@Global()` `GeoModule` |
 * | `ORGANIZATION_LOCATIONS` | an organization's status, founder and active locations (P101c), and their public phones (P101d) | `@Global()` `BusinessModule` |
 * | `AudienceRuleRegistry` (its own, exported) | `followers`, `reviewers`, `diners` and `service_customers` resolvers registered by `social`, `content`, `restaurant` and `services` (P101g) | this module |
 * | `TelephonyRegistry`, `CREDENTIAL_VAULT` | call-tracking numbers; Conversion API keys (P101d) | `ReceptionistModule` (imported, in both roots already); `@Global()` `IdentityModule` |
 * | `AdNetworkRegistry` (its own, exported) | third-party network adapters — none ships (P106e) | this module |
 *
 * Nothing here reads another module's table, and no other module reads these.
 *
 * ## `forRoot({ processors })`
 *
 * `api-core` serves and triggers; `api-worker` drains the `ads` queue (the
 * minutely flush and the daily billing run) and holds the data-rights
 * contributor. Both register the domain-event listener — the event bus shares
 * one consumer group, so each envelope is handled once.
 */

import { Global, Module, type DynamicModule } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';

import { ReceptionistModule } from '../ai/receptionist/receptionist.module.js';
import { AdminAdsController } from './admin-ads.controller.js';
import { AdminAttributionController } from './attribution/admin-attribution.controller.js';
import { AttributionStore } from './attribution/attribution.store.js';
import { CallTrackingWebhookController } from './attribution/call-tracking-webhook.controller.js';
import { CallTrackingService } from './attribution/call-tracking.service.js';
import { ConversionKeysService } from './attribution/conversion-keys.service.js';
import { ConversionsController } from './attribution/conversions.controller.js';
import {
  BusinessCounterCodesController,
  CounterCodesController,
} from './attribution/counter-codes.controller.js';
import { OfflineConversionService } from './attribution/offline-conversion.service.js';
import { OrganizationAttributionController } from './attribution/organization-attribution.controller.js';
import { AdsAnnouncer } from './ads.announcer.js';
import { ADS_QUEUE } from './ads.constants.js';
import { AdsController } from './ads.controller.js';
import { AdsDataRightsContributor } from './ads-data-rights.contributor.js';
import { AdsProcessor, AdsScheduler } from './ads.jobs.js';
import { AdsEventListener } from './ads.listener.js';
import { AdsStore } from './ads.store.js';
import { AdCreditService } from './billing/ad-credit.service.js';
import { AD_LEAD_CREDITS, type AdLeadCreditsPort } from './billing/ad-lead-credits.port.js';
import { AdInvoiceService } from './billing/ad-invoice.service.js';
import { BusinessAdsController } from './business-ads.controller.js';
import { AdPricingService } from './campaigns/ad-pricing.service.js';
import { AdSubjectsService } from './campaigns/ad-subjects.service.js';
import { AdvertiserService } from './campaigns/advertiser.service.js';
import { CampaignService } from './campaigns/campaign.service.js';
import { ADS_ENTITIES } from './entities/ads.entities.js';
import { AD_OPTIMIZER, NoAdOptimizer } from './optimizer/ad-optimizer.port.js';
import { PromotionService } from './promotions/promotion.service.js';
import { AdCandidateCache } from './serving/ad-candidate.cache.js';
import { AdCountersService } from './serving/ad-counters.service.js';
import { AdServer } from './serving/ad-server.service.js';
import { ClickService } from './serving/click.service.js';
import { SPONSORED_CLICKS, SPONSORED_UNITS } from './serving/sponsored-units.port.js';
import { AD_UPGRADE_PROMPTS } from './serving/upgrade-prompts.port.js';
import { AdUpgradePromptService } from './serving/upgrade-prompts.service.js';
import { SPONSORED_SUBJECTS } from './serving/sponsored-subjects.port.js';
import { SponsoredSubjects } from './serving/sponsored-subjects.service.js';
import { MeAdsController } from './me-ads.controller.js';
import { ViewerKeysService } from './serving/viewer-keys.service.js';
import { AdStatsService } from './stats/ad-stats.service.js';
import { AdsAnalyticsSource } from './analytics/ads-analytics.source.js';
import { AdContractService } from './enterprise/ad-contract.service.js';
import { AdminAdContractsController } from './enterprise/admin-ad-contracts.controller.js';
import { EnterpriseAdsStore } from './enterprise/enterprise-ads.store.js';
import { EnterpriseCampaignService } from './enterprise/enterprise-campaign.service.js';
import { EnterpriseInvoiceService } from './enterprise/enterprise-invoice.service.js';
import { EnterpriseServingService } from './enterprise/enterprise-serving.service.js';
import { OrganizationAdsController } from './enterprise/organization-ads.controller.js';
import { AdminAdAudiencesController } from './audiences/admin-ad-audiences.controller.js';
import { AudienceRuleRegistry } from './audiences/audience-rule.registry.js';
import { AudienceService } from './audiences/audience.service.js';
import { AudienceStore } from './audiences/audience.store.js';
import { OrganizationAudiencesController } from './audiences/organization-audiences.controller.js';
import { RetargetingService } from './audiences/retargeting.service.js';
import { BusinessCoBrandingController } from './creatives/business-co-branding.controller.js';
import { CoBrandNotifier } from './creatives/co-brand-notifier.js';
import { CreativeVariantService } from './creatives/creative-variant.service.js';
import { CreativeVariantStore } from './creatives/creative-variant.store.js';
import { AdminEmailAdsController } from './email/admin-email-ads.controller.js';
import { BusinessEmailAdsController } from './email/business-email-ads.controller.js';
import { EmailAdBookingsService } from './email/email-ad-bookings.service.js';
import { EmailAdClicksController } from './email/email-ad-clicks.controller.js';
import { EmailAdFiller } from './email/email-ad-filler.service.js';
import { EmailAdMemory } from './email/email-ad-memory.service.js';
import { EmailAdStore } from './email/email-ad.store.js';
import { EMAIL_ADS } from './email/email-ads.port.js';
import { AdNetworkRegistry } from './syndication/ad-network.registry.js';
import { AdminAdNetworksController } from './syndication/admin-ad-networks.controller.js';
import { BusinessNetworkReachController } from './syndication/business-network-reach.controller.js';
import { SyndicationService } from './syndication/syndication.service.js';
import { SyndicationStore } from './syndication/syndication.store.js';

export interface AdsModuleOptions {
  /** `true` in `api-worker`: drain the `ads` queue and schedule its jobs. */
  readonly processors: boolean;
}

/** `AD_LEAD_CREDITS` as the two methods of the credit service the port names. */
function leadCreditsPortOf(credits: AdCreditService): AdLeadCreditsPort {
  return {
    campaignOf: (campaignId) => credits.campaignOf(campaignId),
    grant: (input, manager) => credits.grantForLead(input, manager),
  };
}

@Global()
@Module({})
export class AdsModule {
  static forRoot(options: AdsModuleOptions): DynamicModule {
    return {
      module: AdsModule,
      imports: [
        TypeOrmModule.forFeature(ADS_ENTITIES),
        // P101d · `TelephonyRegistry` for call-tracking numbers (ADR-144).
        ReceptionistModule,
        ...(options.processors ? [BullModule.registerQueue({ name: ADS_QUEUE })] : []),
      ],
      controllers: [
        AdsController,
        MeAdsController,
        BusinessAdsController,
        AdminAdsController,
        // P101c · enterprise ads: an organization's contracts, campaigns and invoices (ADR-143).
        OrganizationAdsController,
        AdminAdContractsController,
        // P101d · offline attribution: keys, numbers, the Conversion API and the tracking webhook (ADR-144).
        OrganizationAttributionController,
        ConversionsController,
        CallTrackingWebhookController,
        AdminAttributionController,
        // P101p · counter codes: asked by the clicker, redeemed at the location's till (q987).
        CounterCodesController,
        BusinessCounterCodesController,
        // P101g · audiences, retargeting and the creative engine (ADR-145).
        OrganizationAudiencesController,
        BusinessCoBrandingController,
        AdminAdAudiencesController,
        // P106e · syndicated and email advertising (ADR-166).
        AdminAdNetworksController,
        BusinessNetworkReachController,
        AdminEmailAdsController,
        BusinessEmailAdsController,
        EmailAdClicksController,
      ],
      providers: [
        // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
        AdsAnalyticsSource,
        AdsStore,
        AdsAnnouncer,
        AdSubjectsService,
        AdPricingService,
        AdvertiserService,
        CampaignService,
        PromotionService,
        AdInvoiceService,
        // TASK-318 · ad credits: granted, applied by the invoice run, voided.
        AdCreditService,
        // TASK-323 · the lead credit the services module asks for.
        { provide: AD_LEAD_CREDITS, useFactory: leadCreditsPortOf, inject: [AdCreditService] },
        AdStatsService,
        AdCountersService,
        ViewerKeysService,
        AdCandidateCache,
        AdServer,
        { provide: SPONSORED_UNITS, useExisting: AdServer },
        // TASK-092g · the "remove ads" prompt, minted by the serve and claimed by
        // `modules/commerce`'s checkout through the port.
        AdUpgradePromptService,
        { provide: AD_UPGRADE_PROMPTS, useExisting: AdUpgradePromptService },
        SponsoredSubjects,
        { provide: SPONSORED_SUBJECTS, useExisting: SponsoredSubjects },
        ClickService,
        // TASK-322 · a click that happened on the server: a quote request delivered to a sponsored business.
        { provide: SPONSORED_CLICKS, useExisting: ClickService },
        NoAdOptimizer,
        { provide: AD_OPTIMIZER, useExisting: NoAdOptimizer },
        // P101c · enterprise ads (ADR-143).
        EnterpriseAdsStore,
        AdContractService,
        EnterpriseCampaignService,
        EnterpriseInvoiceService,
        EnterpriseServingService,
        // P101d · offline attribution (ADR-144).
        AttributionStore,
        OfflineConversionService,
        ConversionKeysService,
        CallTrackingService,
        // P101g · audiences, retargeting and the creative engine (ADR-145).
        AudienceRuleRegistry,
        RetargetingService,
        AudienceStore,
        AudienceService,
        CreativeVariantStore,
        CreativeVariantService,
        CoBrandNotifier,
        // P106e · syndicated and email advertising (ADR-166).
        AdNetworkRegistry,
        SyndicationStore,
        SyndicationService,
        EmailAdStore,
        EmailAdMemory,
        EmailAdBookingsService,
        EmailAdFiller,
        { provide: EMAIL_ADS, useExisting: EmailAdFiller },
        AdsEventListener,
        AdsDataRightsContributor,
        ...(options.processors ? [AdsProcessor, AdsScheduler] : []),
      ],
      // P101g · `AudienceRuleRegistry`, so the modules that own a rule's fact register its resolver.
      // P106e · `EMAIL_ADS` for the senders of email-ad templates, `AdNetworkRegistry` for adapters.
      exports: [
        SPONSORED_UNITS,
        SPONSORED_CLICKS,
        AD_LEAD_CREDITS,
        SPONSORED_SUBJECTS,
        AD_UPGRADE_PROMPTS,
        AudienceRuleRegistry,
        EMAIL_ADS,
        AdNetworkRegistry,
      ],
    };
  }
}
