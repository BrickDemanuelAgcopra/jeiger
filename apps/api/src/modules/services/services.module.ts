/**
 * `modules/services` — Request a Quote, leads, quotes, response metrics and
 * appointments (P80 · `SVC-1`; PDD §4 `services`; feature map §21; ADR-088).
 *
 * ## What it reaches for
 *
 * Every other module's facts through a port or an exported service, never a
 * table: `SERVICE_PROVIDERS` (business — published, owner, categories, pin,
 * country, zone), `BUSINESS_THREADS` (social — the lead's inbox thread),
 * `EntitlementResolver` and `ModeEligibilityRegistry` (entitlement — `can('raq')`
 * and `TAX-4`'s category rule), `RbacService` (who works an inbox),
 * `CategoryService` (taxonomy — the ancestor path), `MEDIA_LOOKUP` and
 * `MediaOwnerRegistry` (content — a project's photos), `AI_ENGINE`,
 * `NotificationsService`, `ConfigStore`, `FlagsService`, `AuditService`,
 * `EventBusPublisher`, `DataRightsRegistry`. All `@Global()`, so this module
 * imports only its own entities and exports nothing.
 *
 * ## Composition roots
 *
 * `app.module.ts` for the routes and the `message.sent` listener;
 * `api-worker.module.ts` because the data-rights contributor must exist where
 * the erasure job runs (a module absent there is a module whose rows survive an
 * erasure, silently). There is no queue: a project's expiry is settled on
 * every touch, and the metrics are recomputed on every read.
 */

import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { AdminServicesController } from './admin-services.controller.js';
import { AppointmentProviderRegistry } from './appointments/appointment-providers.js';
import { AppointmentService } from './appointments/appointment.service.js';
import { BusinessServicesController } from './business-services.controller.js';
import { SERVICES_ENTITIES } from './entities/services.entities.js';
import { LeadRouter } from './leads/lead-router.service.js';
import { LeadSummaryService } from './leads/lead-summary.service.js';
import { LeadCreditService } from './leads/lead-credit.service.js';
import { LeadService } from './leads/lead.service.js';
import { MeAppointmentsController, MeServiceProjectsController } from './me-services.controller.js';
import { ProjectService } from './projects/project.service.js';
import { QuestionnaireService } from './questionnaires/questionnaire.service.js';
import { ServiceProjectMediaOwnerContributor } from './service-project-media-owner.contributor.js';
import { ServicesAnnouncer } from './services.announcer.js';
import { ServicesController } from './services.controller.js';
import { ServicesDataRightsContributor } from './services-data-rights.contributor.js';
import { ServicesMessageListener } from './services.listener.js';
import { ServicesStore } from './services.store.js';
import { ServiceSettingsService } from './settings/service-settings.service.js';
import { ServiceSuggestionService } from './suggest/service-suggestion.service.js';
import { ServiceTargetsService } from './targets/service-targets.service.js';
import { ServiceLeadRoutingFacts } from './leads/lead-routing-facts.contributor.js';
import { ServicesAnalyticsSource } from './analytics/services-analytics.source.js';
import { BUSINESS_LEADS } from './public-api/business-leads.port.js';
import { BusinessLeadsSource } from './public-api/business-leads.source.js';
import { ServiceCustomerAudienceRules } from './leads/service-customer-audience-rules.js';

@Module({
  imports: [TypeOrmModule.forFeature(SERVICES_ENTITIES)],
  controllers: [
    ServicesController,
    MeServiceProjectsController,
    MeAppointmentsController,
    BusinessServicesController,
    AdminServicesController,
  ],
  providers: [
    // P89 · `ANA-1`: this module's daily figures, registered with `AnalyticsSourceRegistry`.
    ServicesAnalyticsSource,
    // P101b · `ADS-3`: what an organization's lead routing may ask about a lead.
    ServiceLeadRoutingFacts,
    ServicesStore,
    // P101g · `ADS-3`: the `service_customers` audience rule, answered for one viewer at a serve.
    ServiceCustomerAudienceRules,
    ServicesAnnouncer,
    ServiceTargetsService,
    QuestionnaireService,
    ServiceSettingsService,
    LeadRouter,
    // P84b · `AI-1`, `INB-1`. Provided here and driven by `ServicesJobsModule`,
    // which `api-worker` alone imports: the vendor call belongs to the worker,
    // and `api-core` only enqueues.
    LeadSummaryService,
    ProjectService,
    LeadService,
    // TASK-323 · a credit asked for an invalid sponsored lead.
    LeadCreditService,
    AppointmentProviderRegistry,
    AppointmentService,
    ServiceSuggestionService,
    ServicesMessageListener,
    // Registered into other modules' registries in their own `onModuleInit`. Injected by nothing.
    ServiceProjectMediaOwnerContributor,
    ServicesDataRightsContributor,
    // P91 · `INT-1`: a business's own leads, for the public Leads API.
    BusinessLeadsSource,
    { provide: BUSINESS_LEADS, useExisting: BusinessLeadsSource },
  ],
  // `LeadSummaryService` for `ServicesJobsModule`, and (P91) `BUSINESS_LEADS` for
  // `PublicApiModule`. `ServicesModule` is a static module, so importing it there
  // yields Nest's cached instance rather than a second graph — the `forRoot`
  // hazard P64 records does not apply.
  exports: [LeadSummaryService, BUSINESS_LEADS],
})
export class ServicesModule {}
